package model

import (
	"slices"
	"time"

	"github.com/QuantumNous/new-api/common"
	"gorm.io/gorm"
)

type UsageDay struct {
	CreatedAt int64 `json:"created_at"`
	Quota     int64 `json:"quota"`
	Count     int64 `json:"count"`
	Tokens    int64 `json:"token_used"`
}

type PeriodUsage struct {
	Input      int64      `json:"input_tokens"`
	Output     int64      `json:"output_tokens"`
	Requests   int64      `json:"requests"`
	CacheRead  int64      `json:"cache_read"`
	CacheInput int64      `json:"cache_input"`
	Days       []UsageDay `json:"days"`
}

// Cache reads are already part of OpenAI input. Native Claude reports them
// separately. Only comparable records contribute to the cache hit rate.
func recordedInput(prompt int64, other string) (input, read int64, comparable bool) {
	var m struct {
		Billing struct {
			Length *int64 `json:"len"`
			Read   *int64 `json:"cr"`
			Image  int64  `json:"img_cr"`
			Write  int64  `json:"cc"`
			Hour   int64  `json:"cc1h"`
			Twelve int64  `json:"cc12h"`
		} `json:"billing_tokens"`
		Total    *int64 `json:"input_tokens_total"`
		Read     *int64 `json:"cache_tokens"`
		Write    *int64 `json:"cache_write_tokens"`
		Creation int64  `json:"cache_creation_tokens"`
		Short    int64  `json:"cache_creation_tokens_5m"`
		Hour     int64  `json:"cache_creation_tokens_1h"`
		Twelve   int64  `json:"cache_creation_tokens_12h"`
		Semantic string `json:"usage_semantic"`
		Claude   bool   `json:"claude"`
	}
	if other == "" || common.UnmarshalJsonStr(other, &m) != nil {
		return prompt, 0, false
	}
	b := m.Billing
	if m.Read == nil && b.Read != nil && (*b.Read > 0 || b.Image > 0) {
		v := *b.Read + b.Image
		m.Read = &v
	}
	if m.Read != nil {
		read = *m.Read
	}
	split := m.Short + m.Hour + m.Twelve
	switch {
	case b.Length != nil:
		input = *b.Length
	case m.Total != nil:
		input = *m.Total
	case m.Claude || m.Semantic == "anthropic":
		write := max(m.Creation, split, b.Write+b.Hour+b.Twelve)
		if m.Write != nil {
			write = *m.Write
		}
		input = prompt + read + write
	case m.Semantic == "" && split > 0:
		return prompt, 0, false
	default:
		input = prompt
	}
	if input < 0 {
		return prompt, 0, false
	}
	return input, read, m.Read != nil && read >= 0 && read <= input
}

// Stream only the fields needed for the user's summary. This keeps memory
// proportional to calendar days, and avoids database-specific JSON functions.
func (s *Stat) collectPeriod(tx *gorm.DB, zone *time.Location) error {
	rows, err := tx.Select("created_at, quota, prompt_tokens, completion_tokens, other").Rows()
	if err != nil {
		return err
	}
	defer rows.Close()
	period := &PeriodUsage{Days: []UsageDay{}}
	days := map[int64]*UsageDay{}
	for rows.Next() {
		var created, quota, prompt, output int64
		var other *string
		if err := rows.Scan(&created, &quota, &prompt, &output, &other); err != nil {
			return err
		}
		input := prompt
		if other != nil {
			total, read, ok := recordedInput(prompt, *other)
			input = total
			if ok {
				period.CacheRead += read
				period.CacheInput += input
			}
		}
		s.Quota += int(quota)
		period.Input += input
		period.Output += output
		period.Requests++
		if common.DataExportEnabled {
			y, m, d := time.Unix(created, 0).In(zone).Date()
			key := time.Date(y, m, d, 0, 0, 0, 0, time.UTC).Unix()
			day := days[key]
			if day == nil {
				day = &UsageDay{CreatedAt: created}
				days[key] = day
			}
			day.CreatedAt = min(day.CreatedAt, created)
			day.Count++
			day.Quota += quota
			day.Tokens += input + output
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for _, day := range days {
		period.Days = append(period.Days, *day)
	}
	slices.SortFunc(period.Days, func(a, b UsageDay) int { return int(a.CreatedAt - b.CreatedAt) })
	s.Period = period
	return nil
}
