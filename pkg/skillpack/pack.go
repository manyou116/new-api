// Package skillpack handles inert, bounded text bundles. No uploaded code is run.
package skillpack

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"embed"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"maps"
	"net/url"
	"path"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	"gopkg.in/yaml.v3"
)

//go:embed codex-image-studio/SKILL.md codex-image-studio/agents/openai.yaml codex-image-studio/scripts/generate_image.py firefly.gif
var assets embed.FS

const MaxBytes = 2 << 20
const DefaultSlug = "codex-image-studio"

var (
	Slug       = regexp.MustCompile("^[a-z0-9]+(-[a-z0-9]+)*$")
	Version    = regexp.MustCompile("^[0-9]{1,6}\\.[0-9]{1,6}\\.[0-9]{1,6}$")
	component  = regexp.MustCompile("^[a-zA-Z0-9_][a-zA-Z0-9._-]{0,79}$")
	reserved   = regexp.MustCompile("(?i)^(con|prn|aux|nul|com[0-9]|lpt[0-9])([.]|$)")
	secret     = regexp.MustCompile("(?i)(sk-[a-z0-9_-]{16,}|-----BEGIN [A-Z ]*PRIVATE KEY|gh[pousr]_[a-z0-9]{20,}|(api_key|password|access_token)[ \\t]*=[ \\t]*['\"]?[a-z0-9_./+-]{16,})")
	ErrInvalid = errors.New("Invalid skill package")
)

type Listing struct {
	Name        string   `json:"name"`
	Description string   `json:"description"`
	Cover       string   `json:"cover"`
	Tags        string   `json:"tags"`
	Category    string   `json:"category"`
	Examples    []string `json:"examples"`
}
type Package struct {
	Prompt       string            `json:"prompt"`
	Client       string            `json:"client"`
	Requirements string            `json:"requirements"`
	Instructions string            `json:"instructions"`
	Notes        string            `json:"notes"`
	Files        map[string]string `json:"files"`
}
type Draft struct {
	Listed   bool    `json:"listed"`
	Featured bool    `json:"featured"`
	Priority int     `json:"priority"`
	Listing  Listing `json:"listing"`
	Package  Package `json:"package"`
	Version  string  `json:"version"`
}

func Builtin() (Draft, error) {
	files := map[string]string{}
	for _, name := range []string{"SKILL.md", "agents/openai.yaml", "scripts/generate_image.py"} {
		b, err := assets.ReadFile(DefaultSlug + "/" + name)
		if err != nil {
			return Draft{}, err
		}
		files[name] = string(b)
	}
	return Draft{
		Version: "1.0.0",
		Listing: Listing{
			Name:        "Codex Image Studio",
			Description: "在 Codex 里描述你想要的画面，生成的图片直接保存到项目。用参考图调整细节，或把静态灵感变成循环动图。",
			Cover:       "/api/skills/art/firefly.gif",
			Tags:        "文生图,参考图编辑,批量创作,GIF",
			Category:    "图像创作",
			Examples: []string{
				"画一张月下莲池的横版封面，深青色剪纸层叠，萤火虫点亮水面。",
				"保留参考图里的香水瓶和标签，把背景换成清晨的磨砂玻璃与柔和日光。",
				"用 Sunburst 生成一张萤火虫绕睡莲飞舞的循环 GIF，9 帧，每帧 200 毫秒。",
			},
		},
		Package: Package{
			Client:       "Codex",
			Requirements: "Python 3.11+ · Factory API Key",
			Prompt:       "安装 {{skill_slug}} 后，请告诉我如何在 Codex 中使用它。",
			Instructions: "检查 Python 版本。引导我在本机配置 FACTORY_IMAGE_API_KEY，可用 ~/.codex/secrets/factory-image.env，权限仅限本人。默认使用 https://ai.factory.pub/v1。仅运行 --check 检查配置，不生成图片。",
			Notes:        "支持单张生成、参考图编辑、批量任务和 GIF 动图。",
			Files:        files,
		},
	}, nil
}

func Artwork() ([]byte, error) { return assets.ReadFile("firefly.gif") }

func (l Listing) Valid() bool {
	if strings.TrimSpace(l.Name) == "" || len(l.Name) > 160 || len(l.Description) > 4096 || len(l.Examples) > 12 || len(l.Tags) > 300 || len(l.Category) > 100 {
		return false
	}
	if secret.MatchString(strings.Join([]string{l.Name, l.Description, l.Tags, l.Category, l.Cover}, " ")) {
		return false
	}
	for _, ex := range l.Examples {
		if secret.MatchString(ex) || len(ex) > 2000 {
			return false
		}
	}
	if l.Cover == "" || l.Cover == "/api/skills/art/firefly.gif" {
		return true
	}
	u, err := url.Parse(l.Cover)
	return len(l.Cover) <= 1024 && err == nil && u.Scheme == "https" && u.Hostname() != "" && u.User == nil && u.RawQuery == "" && u.Fragment == ""
}

func validPath(name string) bool {
	if !fs.ValidPath(name) || len(name) > 210 || strings.Count(name, "/") > 5 {
		return false
	}
	for part := range strings.SplitSeq(name, "/") {
		if !component.MatchString(part) || reserved.MatchString(part) || strings.HasSuffix(part, ".") || strings.Contains(strings.ToLower(part), ".env") {
			return false
		}
	}
	return true
}

func (p Package) Validate(slug string, publishing bool) error {
	if !Slug.MatchString(slug) || len(slug) > 64 || reserved.MatchString(slug) {
		return ErrInvalid
	}
	if len(p.Files) == 0 || len(p.Prompt) > 1024 || len(p.Files) > 64 || len(p.Client) > 64 || len(p.Instructions) > 4096 || len(p.Notes) > 4096 || len(p.Requirements) > 1024 || secret.MatchString(strings.Join([]string{p.Client, p.Prompt, p.Instructions, p.Notes, p.Requirements}, " ")) {
		return ErrInvalid
	}
	total := 0
	seen := map[string]bool{}
	for name, data := range p.Files {
		total += len(data)
		lower := strings.ToLower(name)
		if !validPath(slug+"/"+name) || secret.MatchString(name) || seen[lower] || !slices.Contains([]string{".md", ".txt", ".json", ".yaml", ".yml", ".py", ".js", ".ts", ".sh"}, path.Ext(lower)) || total > MaxBytes || !utf8.ValidString(data) || strings.ContainsRune(data, 0) || secret.MatchString(data) {
			return ErrInvalid
		}
		seen[lower] = true
	}
	for name := range seen {
		for dir := path.Dir(name); dir != "."; dir = path.Dir(dir) {
			if seen[dir] {
				return ErrInvalid
			}
		}
	}
	if _, ok := p.Files["SKILL.md"]; !ok {
		return ErrInvalid
	}
	if !publishing {
		return nil
	}
	body, ok := strings.CutPrefix(strings.ReplaceAll(p.Files["SKILL.md"], "\r\n", "\n"), "---\n")
	meta, content, end := strings.Cut(body, "\n---\n")
	var front struct {
		Name        string
		Description string
	}
	if !ok || !end || len(meta) > 8192 || yaml.Unmarshal([]byte(meta), &front) != nil || front.Name != slug || strings.TrimSpace(front.Description) == "" || strings.TrimSpace(content) == "" || strings.TrimSpace(p.Client) == "" {
		return ErrInvalid
	}
	return nil
}

// Import accepts a flat bundle or a single directory named after the skill.
func Import(slug string, data []byte) (map[string]string, error) {
	zr, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil || len(zr.File) > 100 || len(data) > MaxBytes {
		return nil, ErrInvalid
	}
	wrapped := true
	for _, f := range zr.File {
		if !strings.HasPrefix(f.Name, slug+"/") {
			wrapped = false
		}
	}
	files := map[string]string{}
	remaining := MaxBytes
	for _, f := range zr.File {
		if !validPath(strings.TrimSuffix(f.Name, "/")) || f.Mode()&fs.ModeSymlink != 0 {
			return nil, ErrInvalid
		}
		if f.FileInfo().IsDir() {
			continue
		}
		name := f.Name
		if wrapped {
			name = strings.TrimPrefix(name, slug+"/")
		}
		if _, dup := files[name]; dup || !f.Mode().IsRegular() || f.UncompressedSize64 > uint64(remaining) {
			return nil, ErrInvalid
		}
		r, err := f.Open()
		if err != nil {
			return nil, ErrInvalid
		}
		b, err := io.ReadAll(io.LimitReader(r, int64(remaining)+1))
		r.Close()
		if err != nil || len(b) > remaining {
			return nil, ErrInvalid
		}
		files[name] = string(b)
		remaining -= len(b)
	}
	p := Package{Files: files, Client: "import"}
	return files, p.Validate(slug, true)
}

// Build pins the exact published bytes; clients verify the digest before extraction.
func (p Package) Build(slug string) ([]byte, string, error) {
	if err := p.Validate(slug, true); err != nil {
		return nil, "", err
	}
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for _, name := range slices.Sorted(maps.Keys(p.Files)) {
		w, err := zw.Create(slug + "/" + name)
		if err != nil {
			return nil, "", err
		}
		if _, err = io.WriteString(w, p.Files[name]); err != nil {
			return nil, "", err
		}
	}
	if err := zw.Close(); err != nil {
		return nil, "", err
	}
	if buf.Len() > MaxBytes {
		return nil, "", ErrInvalid
	}
	return buf.Bytes(), fmt.Sprintf("%x", sha256.Sum256(buf.Bytes())), nil
}
