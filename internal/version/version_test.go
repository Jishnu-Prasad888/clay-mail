package version

import (
	"os"
	"regexp"
	"strings"
	"testing"
)

// Wails reads the version for Windows and macOS builds from its own file.
func TestBuildConfigHasTheSameVersion(t *testing.T) {
	config, err := os.ReadFile("../../build/config.yml")
	if err != nil {
		t.Fatal(err)
	}
	if !regexp.MustCompile(`^\d+\.\d+\.\d+$`).MatchString(String) {
		t.Fatalf("VERSION is %q", String)
	}
	if !strings.Contains(string(config), `version: "`+String+`"`) {
		t.Fatalf("build/config.yml doesn't say version %s", String)
	}
}
