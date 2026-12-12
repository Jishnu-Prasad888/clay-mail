// Package version holds the version of the app, the CLI and the packages.
package version

import (
	_ "embed"
	"strings"
)

//go:embed VERSION
var file string

// String is the version from the VERSION file, such as "2.0.0".
var String = strings.TrimSpace(file)
