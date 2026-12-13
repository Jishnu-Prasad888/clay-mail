package model

import (
	"os"
	"regexp"
	"slices"
	"strings"
)

// PreferencesVersion is bumped when a default changes for existing installs;
// see Migrate.
const PreferencesVersion = 4

// oldAccent was the default before version 4.
const oldAccent = "#0b57d0"

type Preferences struct {
	Version        int    `json:"version"`
	GoogleClientID string `json:"googleClientId"`
	// Appearance.
	Theme        string `json:"theme"` // light | dark | system
	SurfaceColor string `json:"surfaceColor"`
	AccentColor  string `json:"accentColor"`
	Density      string `json:"density"`     // comfortable | compact
	ReadingPane  string `json:"readingPane"` // right | none
	// Desktop.
	Autostart       bool `json:"autostart"`
	RunInBackground bool `json:"runInBackground"`
	// Notifications.
	NotificationsEnabled bool     `json:"notificationsEnabled"`
	MutedAccountIDs      []string `json:"mutedAccountIds"`
	NotifyQueue          bool     `json:"notifyQueue"`
	// Mail.
	SyncIntervalMinutes int               `json:"syncIntervalMinutes"`
	UndoSendSeconds     int               `json:"undoSendSeconds"`
	LoadRemoteImages    bool              `json:"loadRemoteImages"`
	RunMailScripts      bool              `json:"runMailScripts"`
	MarkReadOnOpen      bool              `json:"markReadOnOpen"`
	KeyboardShortcuts   bool              `json:"keyboardShortcuts"`
	DefaultAccountID    string            `json:"defaultAccountId"`
	Signatures          map[string]string `json:"signatures"`
	// Agents.
	AgentReadAccess bool `json:"agentReadAccess"`
}

func DefaultPreferences() Preferences {
	return Preferences{
		Version:              PreferencesVersion,
		GoogleClientID:       strings.TrimSpace(os.Getenv("GOOGLE_CLIENT_ID")),
		Theme:                "system",
		SurfaceColor:         "#f8fafd",
		AccentColor:          "#4085f5",
		Density:              "comfortable",
		ReadingPane:          "right",
		RunInBackground:      true,
		NotificationsEnabled: true,
		MutedAccountIDs:      []string{},
		NotifyQueue:          true,
		SyncIntervalMinutes:  1,
		UndoSendSeconds:      10,
		MarkReadOnOpen:       true,
		KeyboardShortcuts:    true,
		Signatures:           map[string]string{},
		AgentReadAccess:      true,
	}
}

// Migrate brings preferences saved by an older version up to date. Version 3
// asks before images load and scripts run, and remembers the answer for each
// sender; version 2 allowed both for everybody. Version 4 has a new look with
// another default accent.
func (p *Preferences) Migrate() {
	if p.Version < 3 {
		p.LoadRemoteImages = false
		p.RunMailScripts = false
	}
	if p.Version < 4 && strings.EqualFold(p.AccentColor, oldAccent) {
		p.AccentColor = DefaultPreferences().AccentColor
	}
	p.Version = PreferencesVersion
}

// Normalize fills fields that older stored preferences do not have.
func (p *Preferences) Normalize() {
	d := DefaultPreferences()
	if p.Theme == "" {
		p.Theme = d.Theme
	}
	if p.SurfaceColor == "" {
		p.SurfaceColor = d.SurfaceColor
	}
	if p.AccentColor == "" {
		p.AccentColor = d.AccentColor
	}
	if p.Density == "" {
		p.Density = d.Density
	}
	if p.ReadingPane == "" {
		p.ReadingPane = d.ReadingPane
	}
	if p.MutedAccountIDs == nil {
		p.MutedAccountIDs = []string{}
	}
	if p.Signatures == nil {
		p.Signatures = map[string]string{}
	}
	if p.SyncIntervalMinutes == 0 {
		p.SyncIntervalMinutes = d.SyncIntervalMinutes
	}
}

func (p *Preferences) Validate() error {
	id := strings.TrimSpace(p.GoogleClientID)
	if id != "" && !strings.HasSuffix(id, ".apps.googleusercontent.com") {
		return Invalid("That doesn't look like a Google OAuth client ID. It ends in .apps.googleusercontent.com")
	}
	if p.Theme != "light" && p.Theme != "dark" && p.Theme != "system" {
		return Invalid("Unknown theme %q", p.Theme)
	}
	if !IsCSSColor(p.SurfaceColor) || !IsCSSColor(p.AccentColor) {
		return Invalid("Colors must be valid CSS colors")
	}
	if p.Density != "comfortable" && p.Density != "compact" {
		return Invalid("Unknown density")
	}
	if p.ReadingPane != "right" && p.ReadingPane != "none" {
		return Invalid("Unknown reading pane layout")
	}
	if p.SyncIntervalMinutes < 1 || p.SyncIntervalMinutes > 60 {
		return Invalid("Sync interval must be between 1 and 60 minutes")
	}
	if p.UndoSendSeconds < 0 || p.UndoSendSeconds > 30 {
		return Invalid("Undo send can wait up to 30 seconds")
	}
	for _, sig := range p.Signatures {
		if len(sig) > 10_000 {
			return Invalid("Signatures must be 10000 characters or fewer")
		}
	}
	return nil
}

// Muted reports whether new-mail notifications are off for an account.
func (p *Preferences) Muted(accountID string) bool {
	return slices.Contains(p.MutedAccountIDs, accountID)
}

var (
	hexColor  = regexp.MustCompile(`^#([0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$`)
	funcColor = regexp.MustCompile(`^(rgb|rgba|hsl|hsla|hwb|lab|lch|oklab|oklch)\(\s*[-+0-9.%a-z\s,/]+\)$`)
)

// IsCSSColor accepts hex and functional CSS colors.
func IsCSSColor(value string) bool {
	v := strings.ToLower(strings.TrimSpace(value))
	if v == "" || len(v) > 64 {
		return false
	}
	return hexColor.MatchString(v) || funcColor.MatchString(v)
}
