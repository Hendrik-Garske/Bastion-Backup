package agent

import (
	"context"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"time"

	"bastion/internal/platform"
	"bastion/internal/proto"
)

// maxList limits the answer for folders with very many files.
const maxList = 2000

// answerList sends the content of a folder to the server.
func (a *Agent) answerList(ctx context.Context, req proto.ListRequest) {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	if _, err := a.c.JSON(ctx, "POST", "/api/agent/list/"+req.Token, listFolder(req.Path), nil); err != nil {
		a.log.Printf("Ordnerinhalt: %v", err)
	}
}

func listFolder(path string) proto.ListReply {
	out := proto.ListReply{Entries: []proto.ListEntry{}}
	if path == "" {
		if runtime.GOOS == "windows" {
			for _, d := range platform.Drives() {
				out.Entries = append(out.Entries, proto.ListEntry{Name: d, Path: d, Dir: true})
			}
			out.Total = len(out.Entries)
			return out
		}
		path = "/"
	}
	if runtime.GOOS == "windows" && len(path) == 2 && path[1] == ':' {
		path += `\` // "D:" alone is the current folder of the drive
	}
	if !filepath.IsAbs(path) {
		out.Error = "Bitte einen vollständigen Pfad angeben"
		return out
	}
	path = filepath.Clean(path)
	out.Path = path
	if up := filepath.Dir(path); up != path {
		out.Parent = up
	}
	list, err := os.ReadDir(path)
	if err != nil {
		switch {
		case errors.Is(err, fs.ErrNotExist):
			out.Error = path + " gibt es auf diesem System nicht"
		case errors.Is(err, fs.ErrPermission):
			out.Error = "Kein Zugriff auf " + path
		default:
			out.Error = err.Error()
		}
		return out
	}
	list = slices.DeleteFunc(list, func(e fs.DirEntry) bool {
		switch e.Name() {
		case "proc", "sys", "dev", "run": // never part of a backup
			return path == "/"
		case "System Volume Information", "$RECYCLE.BIN", "$Recycle.Bin":
			return runtime.GOOS == "windows"
		}
		return false
	})
	slices.SortFunc(list, func(x, y fs.DirEntry) int {
		if x.IsDir() != y.IsDir() {
			if x.IsDir() {
				return -1
			}
			return 1
		}
		return strings.Compare(strings.ToLower(x.Name()), strings.ToLower(y.Name()))
	})
	out.Total = len(list)
	for _, e := range list[:min(len(list), maxList)] {
		n := proto.ListEntry{Name: e.Name(), Path: filepath.Join(path, e.Name()), Dir: e.IsDir()}
		if e.Type().IsRegular() {
			if st, err := e.Info(); err == nil {
				n.Size = st.Size()
			}
		}
		out.Entries = append(out.Entries, n)
	}
	return out
}
