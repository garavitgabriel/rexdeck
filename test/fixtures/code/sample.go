// Package receipt prints one.
package receipt

import "fmt"

/* Two
   lines. */
const page = `total: %d
	don't "stop"
`

func Print(cents int) string {
	sep := '\''
	if cents == 0 {
		return "free"
	}
	return fmt.Sprintf(page, cents) + string(sep)
}
