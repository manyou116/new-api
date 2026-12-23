package skillpack

import (
	"archive/zip"
	"bytes"
	"io/fs"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestSkillArchive(t *testing.T) {
	d, err := Builtin()
	require.NoError(t, err)
	data, _, err := d.Package.Build(DefaultSlug)
	require.NoError(t, err)
	files, err := Import(DefaultSlug, data)
	require.NoError(t, err)
	assert.Equal(t, d.Package.Files, files)
	_, err = Import("another-skill", data)
	assert.ErrorIs(t, err, ErrInvalid)
	for _, tc := range []struct {
		name, contents string
		mode           fs.FileMode
	}{
		{"../outside.md", "outside", 0644},
		{"scripts/tool.py", "../config", fs.ModeSymlink | 0777},
		{"skill.md", "duplicate", 0644},
		{"notes.txt", "sk-" + strings.Repeat("x", 24), 0644},
		{"notes.txt", strings.Repeat("a", MaxBytes), 0644},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var b bytes.Buffer
			z := zip.NewWriter(&b)
			f, err := z.Create("SKILL.md")
			require.NoError(t, err)
			_, err = f.Write([]byte(files["SKILL.md"]))
			require.NoError(t, err)
			h := &zip.FileHeader{Name: tc.name, Method: zip.Deflate}
			h.SetMode(tc.mode)
			f, err = z.CreateHeader(h)
			require.NoError(t, err)
			_, err = f.Write([]byte(tc.contents))
			require.NoError(t, err)
			require.NoError(t, z.Close())
			_, err = Import(DefaultSlug, b.Bytes())
			assert.ErrorIs(t, err, ErrInvalid)
		})
	}
}
