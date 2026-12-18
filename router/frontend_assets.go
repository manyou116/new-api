package router

import (
	"crypto/sha256"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/gin-gonic/gin"
)

// Only Rsbuild's content-addressed files are interchangeable between releases.
// In particular, never publish HTML, runtime configuration or source maps.
var sharedAssetName = regexp.MustCompile(`^static/([a-zA-Z0-9_@-]+/)*[a-zA-Z0-9_@-][a-zA-Z0-9_@.-]*\.[0-9a-f]{8,64}\.(js|mjs|css|svg|png|ico|jpe?g|webp|gif|avif|woff2?|ttf|eot)(\.LICENSE\.txt)?$`)
var assetReleaseName = regexp.MustCompile(`^rsbuild-[0-9a-f]{64}$`)

// PublishFrontendAssets runs before listening, so even an old replica can serve
// the chunks referenced by the first HTML response from a new replica.
func PublishFrontendAssets(build fs.FS) error {
	store := os.Getenv("FRONTEND_ASSET_STORE")
	if store == "" {
		return nil
	}
	legacy, err := fs.Sub(build, "web/dist")
	if err != nil {
		return err
	}
	if err := publishAssetRelease(filepath.Join(store, "legacy"), legacy); err != nil {
		return fmt.Errorf("legacy: %w", err)
	}
	if dir := os.Getenv("CONSUMER_FRONTEND_DIR"); dir != "" {
		root, err := os.OpenRoot(dir)
		if err != nil {
			return err
		}
		defer root.Close()
		if err := publishAssetRelease(filepath.Join(store, "consumer"), root.FS()); err != nil {
			return fmt.Errorf("consumer: %w", err)
		}
	}
	return nil
}

func publishAssetRelease(dir string, source fs.FS) error {
	var files []string
	err := fs.WalkDir(source, "static", func(name string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.Type().IsRegular() && sharedAssetName.MatchString(name) {
			files = append(files, name)
		}
		return nil
	})
	if err != nil {
		return err
	}
	if len(files) == 0 {
		return errors.New("no hashed frontend assets found")
	}

	// WalkDir returns lexical order. Include lazy chunks, not just index.html's
	// immediate dependencies, and reuse the same snapshot across replicas.
	release := fmt.Sprintf("rsbuild-%x", sha256.Sum256([]byte(strings.Join(files, "\x00"))))
	if err := os.MkdirAll(dir, 0755); err != nil {
		return err
	}
	dest := filepath.Join(dir, release)
	info, err := os.Lstat(dest)
	if errors.Is(err, fs.ErrNotExist) {
		stage, err := os.MkdirTemp(dir, ".publishing-")
		if err != nil {
			return err
		}
		defer os.RemoveAll(stage)
		for _, name := range files {
			body, err := fs.ReadFile(source, name)
			if err != nil {
				return err
			}
			target := filepath.Join(stage, filepath.FromSlash(name))
			if err := os.MkdirAll(filepath.Dir(target), 0755); err != nil {
				return err
			}
			if err := os.WriteFile(target, body, 0644); err != nil {
				return err
			}
		}
		if err := os.Chmod(stage, 0755); err != nil {
			return err
		}
		if err := os.Rename(stage, dest); err != nil {
			// A peer may have committed this same complete snapshot first.
			if peer, statErr := os.Lstat(dest); statErr != nil || !peer.IsDir() {
				return err
			}
		}
	} else if err != nil {
		return err
	} else if !info.IsDir() {
		return fmt.Errorf("not an asset directory: %s", dest)
	}
	now := time.Now()
	if err := os.Chtimes(dest, now, now); err != nil {
		return err
	}
	pruneAssetReleases(dir, now.Add(-7*24*time.Hour))
	return nil
}

// Keep the previous generation even when it ran for months. A rolling update
// can still have old tabs and old replicas long after that build's start date.
func pruneAssetReleases(dir string, cutoff time.Time) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	var old []fs.FileInfo
	for _, entry := range entries {
		if entry.IsDir() && assetReleaseName.MatchString(entry.Name()) {
			if info, err := entry.Info(); err == nil && info.ModTime().Before(cutoff) {
				old = append(old, info)
			}
		}
	}
	slices.SortFunc(old, func(a, b fs.FileInfo) int { return b.ModTime().Compare(a.ModTime()) })
	for _, info := range old[min(2, len(old)):] {
		target := filepath.Join(dir, info.Name())
		if current, err := os.Lstat(target); err == nil && current.IsDir() && current.ModTime().Equal(info.ModTime()) {
			if err := os.RemoveAll(target); err != nil {
				common.SysError(common.LogText("failed to remove old frontend assets: %s", err.Error()))
			}
		}
	}
}

// Discover snapshots on a local miss, not just at startup. Older replicas need
// to see builds published by peers that started after them.
func serveSharedFrontendAsset(c *gin.Context, site, relative string) bool {
	store := os.Getenv("FRONTEND_ASSET_STORE")
	if store == "" || !sharedAssetName.MatchString(relative) {
		return false
	}
	dir := filepath.Join(store, site)
	entries, err := os.ReadDir(dir)
	if err != nil {
		return false
	}
	var dirs []string
	for _, entry := range entries {
		if entry.IsDir() && assetReleaseName.MatchString(entry.Name()) {
			dirs = append(dirs, filepath.Join(dir, entry.Name()))
		}
	}
	return serveFrontendAsset(c, relative, dirs)
}
