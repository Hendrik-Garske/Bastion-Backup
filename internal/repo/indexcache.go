package repo

import (
	"encoding/binary"
	"os"
	"path/filepath"
)

// The index cache holds the index of all finished packs in one file. It is
// written at a clean shutdown (SaveIndexCache) and read and removed by the
// next Open, so it can never be older than the index files: every change
// after the start (new packs, deleted chunks, compaction) happens while it
// does not exist. Packs found on disk but not in it are read as usual;
// packs in it but gone from disk are skipped.
//
// Format: magic | pack count | (pack ID | size | entry count | (chunk ID |
// offset | length)*)* | CRC.

const indexCacheMagic = "BIC1"

type cachedPack struct {
	size    int64
	entries []idxEntry
}

func (s *Store) indexCachePath() string { return filepath.Join(s.dir, "index.cache") }

// SaveIndexCache writes the index of the finished packs, for a fast next
// start. Call it last, when the store is no longer written: Close seals the
// open pack first.
func (s *Store) SaveIndexCache() error {
	s.mu.Lock()
	byPack := map[packID][]idxEntry{}
	for id, l := range s.idx {
		if s.open != nil && l.pack == s.open.id {
			continue // not finished: read from disk next time
		}
		if _, ok := s.packs[l.pack]; ok {
			byPack[l.pack] = append(byPack[l.pack], idxEntry{id: id, off: l.off, n: l.n})
		}
	}
	buf := make([]byte, 0, 8+len(s.packs)*28+len(s.idx)*44+4)
	buf = append(buf, indexCacheMagic...)
	buf = binary.LittleEndian.AppendUint32(buf, uint32(len(s.packs)))
	for p, size := range s.packs {
		entries := byPack[p]
		buf = append(buf, p[:]...)
		buf = binary.LittleEndian.AppendUint64(buf, uint64(size))
		buf = binary.LittleEndian.AppendUint32(buf, uint32(len(entries)))
		for _, e := range entries {
			buf = append(buf, e.id[:]...)
			buf = binary.LittleEndian.AppendUint64(buf, uint64(e.off))
			buf = binary.LittleEndian.AppendUint32(buf, e.n)
		}
	}
	s.mu.Unlock()
	buf = binary.LittleEndian.AppendUint32(buf, checksum(buf))
	return WriteDurable(s.indexCachePath(), buf)
}

// readIndexCache returns nil when there is no valid cache.
func (s *Store) readIndexCache() map[packID]cachedPack {
	b, err := os.ReadFile(s.indexCachePath())
	if err != nil || len(b) < 12 || string(b[:4]) != indexCacheMagic ||
		binary.LittleEndian.Uint32(b[len(b)-4:]) != checksum(b[:len(b)-4]) {
		return nil
	}
	body := b[8 : len(b)-4]
	n := int(binary.LittleEndian.Uint32(b[4:]))
	res := make(map[packID]cachedPack, n)
	for i := 0; i < n; i++ {
		if len(body) < 28 {
			return nil
		}
		var p packID
		copy(p[:], body)
		size := int64(binary.LittleEndian.Uint64(body[16:]))
		cnt := int(binary.LittleEndian.Uint32(body[24:]))
		body = body[28:]
		if len(body) < cnt*44 {
			return nil
		}
		entries := make([]idxEntry, cnt)
		for j := range entries {
			copy(entries[j].id[:], body)
			entries[j].off = int64(binary.LittleEndian.Uint64(body[32:]))
			entries[j].n = binary.LittleEndian.Uint32(body[40:])
			body = body[44:]
		}
		res[p] = cachedPack{size: size, entries: entries}
	}
	if len(body) != 0 {
		return nil
	}
	return res
}
