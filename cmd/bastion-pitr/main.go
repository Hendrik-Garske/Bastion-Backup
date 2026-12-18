// Command bastion-pitr prepares the manifest alongside a completed native
// backup. It does not need a connection to Bastion or to a live database.
package main

import (
	"context"
	"fmt"
	"os"
	"os/signal"

	"bastion/internal/pitr"
)

func main() {
	if len(os.Args) != 3 || os.Args[1] != "seal" {
		fmt.Fprintln(os.Stderr, "Aufruf: bastion-pitr seal <Verzeichnis mit capture.json>")
		os.Exit(2)
	}
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt)
	defer cancel()
	m, err := pitr.Seal(ctx, os.Args[2])
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	fmt.Printf("%s · %s · %d Protokolle · %d Zeitpunkte\n%s\n", m.Instance, m.Engine, len(m.Logs), len(m.Points), m.Entry().ID)
}
