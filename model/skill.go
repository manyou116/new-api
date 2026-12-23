package model

import (
	"encoding/base64"
	"errors"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/pkg/skillpack"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// Skill holds mutable presentation and the only pointer to the active release.
// Never expose this row directly to anonymous clients.
type Skill struct {
	Slug     string   `gorm:"primaryKey;size:64" json:"slug"`
	Revision int64    `json:"revision"`
	Live     string   `gorm:"size:32" json:"live"`
	Listed   bool     `json:"listed"`
	Featured bool     `json:"featured"`
	Priority int      `json:"priority"`
	Listing  LongText `json:"-"`
	Draft    LongText `json:"-"`
}

type SkillVersion struct {
	ID        int64    `json:"-"`
	Slug      string   `gorm:"size:64;uniqueIndex:uk_skill_release" json:"slug"`
	Version   string   `gorm:"size:32;uniqueIndex:uk_skill_release" json:"version"`
	Digest    string   `gorm:"size:64" json:"sha256"`
	Metadata  LongText `json:"-"`
	Files     LongText `json:"-"`
	Archive   LongText `json:"-"`
	CreatedAt int64    `json:"created_at"`
	Publisher int      `json:"publisher"`
	Revoked   bool     `json:"revoked"`
}

type SkillChange struct {
	Revision int64           `json:"revision"`
	Draft    skillpack.Draft `json:"draft"`
	Version  string          `json:"version"`
	Listed   bool            `json:"listed"`
	Featured bool            `json:"featured"`
	Priority int             `json:"priority"`
}

var ErrSkillConflict = errors.New("Skill changed or version unavailable")

func SeedImageSkill() error {
	var n int64
	if err := DB.Model(&Skill{}).Where("slug = ?", skillpack.DefaultSlug).Count(&n).Error; err != nil || n > 0 {
		return err
	}
	draft, err := skillpack.Builtin()
	if err != nil {
		return err
	}
	err = ChangeSkill(skillpack.DefaultSlug, "publish", SkillChange{Draft: draft, Listed: true, Featured: true}, 0)
	if errors.Is(err, ErrSkillConflict) {
		return nil
	}
	return err
}

// PublishedSkill reads the public projection in one statement, so the digest
// and version always belong to the same release, even during a rollback.
type PublishedSkill struct {
	Slug     string
	Live     string
	Featured bool
	Listing  LongText
	Metadata LongText
	Digest   string
}

func PublishedSkills(slug string) ([]PublishedSkill, error) {
	q := DB.Model(&Skill{}).
		Select("skills.slug, skills.live, skills.featured, skills.listing, skill_versions.metadata, skill_versions.digest").
		Joins("JOIN skill_versions ON skill_versions.slug = skills.slug AND skill_versions.version = skills.live").
		Where("skills.listed = ? AND skill_versions.revoked = ?", true, false).
		Order("skills.featured DESC, skills.priority DESC, skills.slug ASC")
	if slug != "" {
		q = q.Where("skills.slug = ?", slug)
	}
	var items []PublishedSkill
	err := q.Scan(&items).Error
	return items, err
}

func ListSkills() ([]Skill, error) {
	var items []Skill
	err := DB.Omit("Draft", "Listing").Order("featured DESC, priority DESC, slug ASC").Find(&items).Error
	return items, err
}

func ReadSkill(slug string) (Skill, error) {
	var item Skill
	err := DB.Where("slug = ?", slug).First(&item).Error
	return item, err
}

func SkillHistory(slug string, admin bool) ([]SkillVersion, error) {
	var versions []SkillVersion
	q := DB.Omit("Files", "Archive").Where("slug = ?", slug).Order("id DESC")
	if !admin {
		q = q.Where("revoked = ?", false)
	}
	err := q.Find(&versions).Error
	return versions, err
}

func ReadSkillVersion(slug, version string, admin, download bool) (SkillVersion, error) {
	var release SkillVersion
	q := DB.Where("slug = ? AND version = ?", slug, version)
	if !admin {
		q = q.Where("revoked = ? AND slug IN (?)", false, DB.Model(&Skill{}).Select("slug").Where("slug = ? AND listed = ?", slug, true))
	}
	switch {
	case download:
		q = q.Omit("Files")
	case admin:
		q = q.Omit("Archive")
	default:
		q = q.Omit("Archive", "Files")
	}
	err := q.First(&release).Error
	return release, err
}

func (v SkillVersion) Package() (skillpack.Package, error) {
	var p skillpack.Package
	if err := common.UnmarshalJsonStr(string(v.Metadata), &p); err != nil {
		return p, err
	}
	if v.Files != "" {
		if err := common.UnmarshalJsonStr(string(v.Files), &p.Files); err != nil {
			return p, err
		}
	}
	return p, nil
}

func ChangeSkill(slug, action string, in SkillChange, actor int) error {
	if !skillpack.Slug.MatchString(slug) || len(slug) > 64 || in.Revision < 0 {
		return skillpack.ErrInvalid
	}
	d := in.Draft
	var release SkillVersion
	if action == "draft" || action == "publish" || action == "listing" {
		if !d.Listing.Valid() {
			return skillpack.ErrInvalid
		}
		if action == "draft" {
			d.Listed, d.Featured, d.Priority = in.Listed, in.Featured, in.Priority
			if len(d.Version) > 32 {
				return skillpack.ErrInvalid
			}
			if err := d.Package.Validate(slug, false); err != nil {
				return err
			}
		}
	}
	if action == "publish" {
		if !skillpack.Version.MatchString(d.Version) {
			return skillpack.ErrInvalid
		}
		archive, digest, err := d.Package.Build(slug)
		if err != nil {
			return err
		}
		files, err := common.Marshal(d.Package.Files)
		if err != nil {
			return err
		}
		metadata := d.Package
		metadata.Files = nil
		info, err := common.Marshal(metadata)
		if err != nil {
			return err
		}
		release = SkillVersion{
			Slug: slug, Version: d.Version, Digest: digest,
			Metadata: LongText(info), Files: LongText(files),
			Archive:   LongText(base64.StdEncoding.EncodeToString(archive)),
			CreatedAt: time.Now().Unix(), Publisher: actor,
		}
	}
	return DB.Transaction(func(tx *gorm.DB) error {
		item := Skill{Slug: slug}
		if in.Revision == 0 {
			if action != "draft" && action != "publish" {
				return ErrSkillConflict
			}
			created := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&item)
			if created.Error != nil {
				return created.Error
			}
			if created.RowsAffected != 1 {
				return ErrSkillConflict
			}
		} else {
			if err := lockForUpdate(tx).Where("slug = ?", slug).First(&item).Error; err != nil {
				return err
			}
			if item.Revision != in.Revision {
				return ErrSkillConflict
			}
		}
		switch action {
		case "draft":
			draft, err := common.Marshal(d)
			if err != nil {
				return err
			}
			item.Draft = LongText(draft)
		case "listing", "publish":
			if action == "publish" {
				var n int64
				if err := tx.Model(&SkillVersion{}).Where("slug = ? AND version = ?", slug, d.Version).Count(&n).Error; err != nil {
					return err
				}
				if n != 0 {
					return ErrSkillConflict
				}
				if err := tx.Create(&release).Error; err != nil {
					return err
				}
				item.Live = d.Version
				item.Draft = ""
			}
			if item.Live == "" {
				return ErrSkillConflict
			}
			listing, err := common.Marshal(d.Listing)
			if err != nil {
				return err
			}
			item.Listing = LongText(listing)
			item.Listed = in.Listed
			item.Featured = in.Featured
			item.Priority = in.Priority
			if action == "listing" && item.Draft != "" {
				var draft skillpack.Draft
				if err := common.UnmarshalJsonStr(string(item.Draft), &draft); err != nil {
					return err
				}
				draft.Listing = d.Listing
				draft.Listed, draft.Featured, draft.Priority = in.Listed, in.Featured, in.Priority
				saved, err := common.Marshal(draft)
				if err != nil {
					return err
				}
				item.Draft = LongText(saved)
			}
		case "rollback", "revoke":
			if strings.TrimSpace(in.Version) == "" {
				return ErrSkillConflict
			}
			var target SkillVersion
			if err := tx.Select("id").Where("slug = ? AND version = ? AND revoked = ?", slug, in.Version, false).First(&target).Error; err != nil {
				return err
			}
			if action == "rollback" {
				item.Live = in.Version
			} else {
				if err := tx.Model(&target).Update("revoked", true).Error; err != nil {
					return err
				}
				if item.Live == in.Version {
					item.Live = ""
					item.Listed = false
				}
			}
		default:
			return skillpack.ErrInvalid
		}
		item.Revision++
		result := tx.Model(&item).Where("revision = ?", in.Revision).Select("Live", "Listed", "Featured", "Priority", "Listing", "Draft", "Revision").Updates(&item)
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return ErrSkillConflict
		}
		return nil
	})
}
