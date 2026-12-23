package controller

import (
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net/http"
	"slices"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/pkg/skillpack"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

func skillError(c *gin.Context, err error) {
	switch {
	case errors.Is(err, gorm.ErrRecordNotFound):
		common.ApiErrorT(c, "Skill or version not found")
	case errors.Is(err, model.ErrSkillConflict):
		common.ApiErrorT(c, "Skill changed or version unavailable")
	case errors.Is(err, skillpack.ErrInvalid):
		common.ApiErrorT(c, "Invalid skill package")
	default:
		common.ApiErrorT(c, "Could not load or save the skill")
	}
}

func SkillArtwork(c *gin.Context) {
	b, err := skillpack.Artwork()
	if err != nil {
		skillError(c, err)
		return
	}
	c.Data(http.StatusOK, "image/gif", b)
}

type skillCard struct {
	Prompt       string            `json:"prompt"`
	Slug         string            `json:"slug"`
	Version      string            `json:"version"`
	Featured     bool              `json:"featured"`
	Listing      skillpack.Listing `json:"listing"`
	Client       string            `json:"client"`
	Requirements string            `json:"requirements"`
	Digest       string            `json:"sha256"`
}

func publicSkill(item model.PublishedSkill) (skillCard, error) {
	card := skillCard{Slug: item.Slug, Version: item.Live, Featured: item.Featured}
	if err := common.UnmarshalJsonStr(string(item.Listing), &card.Listing); err != nil {
		return card, err
	}
	var p skillpack.Package
	err := common.UnmarshalJsonStr(string(item.Metadata), &p)
	card.Prompt = p.Prompt
	card.Client = p.Client
	card.Requirements = p.Requirements
	card.Digest = item.Digest
	return card, err
}

func ListSkills(c *gin.Context) {
	items, err := model.PublishedSkills("")
	if err != nil {
		skillError(c, err)
		return
	}
	cards := make([]skillCard, 0, len(items))
	for _, item := range items {
		card, err := publicSkill(item)
		if err != nil {
			skillError(c, err)
			return
		}
		cards = append(cards, card)
	}
	common.ApiSuccess(c, cards)
}

func GetSkill(c *gin.Context) {
	items, err := model.PublishedSkills(c.Param("slug"))
	if err != nil {
		skillError(c, err)
		return
	}
	if len(items) == 0 {
		skillError(c, gorm.ErrRecordNotFound)
		return
	}
	item := items[0]
	card, err := publicSkill(item)
	if err != nil {
		skillError(c, err)
		return
	}
	history, err := model.SkillHistory(item.Slug, false)
	if err != nil {
		skillError(c, err)
		return
	}
	changes := make([]gin.H, 0, len(history))
	for _, release := range history {
		p, err := release.Package()
		if err != nil {
			skillError(c, err)
			return
		}
		changes = append(changes, gin.H{"version": release.Version, "notes": p.Notes})
	}
	common.ApiSuccess(c, gin.H{"skill": card, "history": changes})
}

func SkillResource(c *gin.Context) {
	slug, version, resource := c.Param("slug"), c.Param("version"), c.Param("resource")
	c.Header("Cache-Control", "no-store")
	c.Header("X-Content-Type-Options", "nosniff")
	if !skillpack.Slug.MatchString(slug) || !skillpack.Version.MatchString(version) || !slices.Contains([]string{"install", "download", "manifest"}, resource) {
		c.Status(404)
		return
	}
	release, err := model.ReadSkillVersion(slug, version, false, resource == "download")
	if errors.Is(err, gorm.ErrRecordNotFound) {
		c.Status(404)
		return
	}
	if err != nil {
		c.Status(500)
		return
	}
	if resource == "download" {
		b, err := base64.StdEncoding.DecodeString(string(release.Archive))
		if err != nil {
			c.Status(500)
			return
		}
		c.Header("Content-Disposition", fmt.Sprintf(`attachment; filename="%s-%s.zip"`, slug, version))
		c.Data(200, "application/zip", b)
		return
	}
	p, err := release.Package()
	if err != nil {
		c.Status(500)
		return
	}
	base := "/api/skills/" + slug + "/releases/" + version
	if resource == "manifest" {
		c.JSON(200, gin.H{"slug": slug, "version": version, "client": p.Client, "requirements": p.Requirements, "sha256": release.Digest, "download": base + "/download", "instructions": p.Instructions})
		return
	}
	c.String(200, `%s · %s · %s
Requirements: %s
Resolve these paths on this same origin. Stop on failed verification or cross-origin redirects.
Manifest: %s/manifest
ZIP: %s/download
SHA-256: %s
Verify the ZIP before extraction. Reject absolute paths, traversal and links. Inspect files before use.
Install only the enclosed %s directory in the user's %s skills folder (Codex: ~/.codex/skills/).
Ask before replacing an existing skill. Back it up first. Preserve credentials and unrelated files.
Never request secrets in chat. Do not run a paid task during installation.
%s
`, slug, version, p.Client, p.Requirements, base, base, release.Digest, slug, p.Client, p.Instructions)
}

func AdminListSkills(c *gin.Context) {
	items, err := model.ListSkills()
	if err != nil {
		skillError(c, err)
		return
	}
	common.ApiSuccess(c, items)
}
func AdminSkill(c *gin.Context) {
	item, err := model.ReadSkill(c.Param("slug"))
	if err != nil {
		skillError(c, err)
		return
	}
	history, err := model.SkillHistory(item.Slug, true)
	if err != nil {
		skillError(c, err)
		return
	}
	var draft skillpack.Draft
	version := c.DefaultQuery("version", item.Live)
	if item.Draft != "" && c.Query("version") == "" {
		if err := common.UnmarshalJsonStr(string(item.Draft), &draft); err != nil {
			skillError(c, err)
			return
		}
		item.Listed, item.Featured, item.Priority = draft.Listed, draft.Featured, draft.Priority
	} else {
		if item.Listing != "" {
			if err := common.UnmarshalJsonStr(string(item.Listing), &draft.Listing); err != nil {
				skillError(c, err)
				return
			}
		}
		if version == "" && len(history) > 0 {
			version = history[0].Version
		}
		if version != "" {
			v, err := model.ReadSkillVersion(item.Slug, version, true, false)
			if err != nil {
				skillError(c, err)
				return
			}
			draft.Package, err = v.Package()
			if err != nil {
				skillError(c, err)
				return
			}
			draft.Version = v.Version
		}
	}
	common.ApiSuccess(c, gin.H{"item": item, "draft": draft, "history": history, "saved": item.Draft != ""})
}
func ChangeSkill(c *gin.Context) {
	slug, action := c.Param("slug"), c.Param("action")
	if !skillpack.Slug.MatchString(slug) || len(slug) > 64 {
		skillError(c, skillpack.ErrInvalid)
		return
	}
	if action == "import" {
		b, err := io.ReadAll(http.MaxBytesReader(c.Writer, c.Request.Body, skillpack.MaxBytes))
		if err != nil {
			skillError(c, skillpack.ErrInvalid)
			return
		}
		files, err := skillpack.Import(slug, b)
		if err != nil {
			skillError(c, err)
			return
		}
		common.ApiSuccess(c, files)
		return
	}
	var in model.SkillChange
	b, err := io.ReadAll(http.MaxBytesReader(c.Writer, c.Request.Body, 6<<20))
	if err != nil || common.Unmarshal(b, &in) != nil {
		skillError(c, skillpack.ErrInvalid)
		return
	}
	if err := model.ChangeSkill(slug, action, in, c.GetInt("id")); err != nil {
		skillError(c, err)
		return
	}
	version := ""
	if action == "rollback" || action == "revoke" {
		version = in.Version
	}
	if action == "publish" {
		version = in.Draft.Version
	}
	recordManageAudit(c, "skill."+action, map[string]any{"slug": slug, "version": version, "revision": in.Revision + 1})
	common.ApiSuccess(c, nil)
}
