package agent

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"time"

	"bastion/internal/pitr"
	"bastion/internal/proto"
)

func (a *Agent) databaseCatalog() *pitr.Catalog {
	root := os.Getenv("BASTION_PITR_DIR")
	if root == "" || a.remote != nil {
		return nil
	}
	catalog, err := pitr.Discover(root)
	if err != nil {
		a.log.Printf("Datenbankkopien: %v", err)
		return nil
	}
	return &catalog
}

func (a *Agent) exportDatabase(ctx context.Context, rep *reporter, job proto.Job) proto.JobResult {
	var r pitr.Request
	root := os.Getenv("BASTION_PITR_DIR")
	if a.remote != nil || root == "" || json.Unmarshal(job.Params, &r) != nil || r.AgentID != a.cfg.AgentID {
		return proto.JobResult{Message: "Datenbankkopien auf diesem Agent nicht freigegeben"}
	}
	ctx, cancel := context.WithTimeout(ctx, 60*time.Minute)
	defer cancel()
	rep.Log("Prüfe Sicherung und Protokolle für %s bis %s", r.Database, r.At.UTC().Format(time.RFC3339Nano))
	result, err := pitr.Recover(ctx, root, r)
	if err != nil {
		a.log.Printf("Datenbankexport %d: %v", job.ID, err)
		if errors.Is(err, os.ErrExist) {
			return proto.JobResult{Message: "Eine Exportdatei mit diesem Namen existiert schon. Bitte neuen Namen wählen."}
		}
		if errors.Is(err, context.DeadlineExceeded) {
			return proto.JobResult{Message: "Zeitlimit von 60 Minuten für den isolierten Export erreicht."}
		}
		return proto.JobResult{Message: "Datenbankexport fehlgeschlagen. Sicherung, Zielname, Container und Agentprotokoll prüfen."}
	}
	rep.Set(func(p *proto.Progress) { p.Files = 1; p.Bytes = result.Bytes; p.Total = result.Bytes; p.Percent = 100 })
	rep.Log("Erreichte Position: %s · SHA-256 %s", result.Position, result.SHA256)
	return proto.JobResult{Success: true, Message: fmt.Sprintf("Datenbank %s als exports/%s exportiert", r.Database, result.Name),
		Report: &proto.RestoreReport{Software: "Bastion-Agent " + proto.Version, Target: "exports/" + result.Name, Files: 1, Bytes: result.Bytes, Items: []string{r.Database, r.At.UTC().Format(time.RFC3339Nano), result.Position, "SHA-256 " + result.SHA256}}}
}
