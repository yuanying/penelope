// Package record writes the Sentinel's records: one line of JSON for each
// connection, request and name lookup, in the shape of
// docs/sentinel-config.md "記録". The log redacts surrogates before writing.
package record

import (
	"encoding/json"
	"io"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/yuanying/penelope/internal/config"
)

// Kind is what a record is of.
type Kind string

const (
	// KindTCP is a connection that was not read as HTTP: passed through
	// as it was, or refused.
	KindTCP Kind = "tcp"
	// KindHTTP is one request read: on an opened host, or in plain HTTP.
	KindHTTP Kind = "http"
	// KindDNS is one name lookup.
	KindDNS Kind = "dns"
)

// Action is what the Sentinel did.
type Action string

const (
	Passthrough Action = "passthrough"
	Open        Action = "open"
	Deny        Action = "deny"
)

// Record is one line.
type Record struct {
	Time time.Time `json:"time"`
	Kind Kind      `json:"kind"`
	// UID is the sender's, when it was found.
	UID   *int   `json:"uid,omitempty"`
	Agent string `json:"agent,omitempty"`
	// Host is the SNI or the Host, or the name looked up.
	Host   string `json:"host,omitempty"`
	Addr   string `json:"addr,omitempty"`
	Port   uint16 `json:"port,omitempty"`
	Action Action `json:"action"`
	Reason string `json:"reason,omitempty"`
	// Method, Path and Status are for a request read.
	Method string `json:"method,omitempty"`
	Path   string `json:"path,omitempty"`
	Status int    `json:"status,omitempty"`
	// QType is the type of a name lookup (A, AAAA, ...).
	QType string `json:"qtype,omitempty"`
	// BytesIn came from the upstream to the sandbox, BytesOut went from
	// the sandbox to the upstream.
	BytesIn  int64         `json:"bytes_in"`
	BytesOut int64         `json:"bytes_out"`
	Duration time.Duration `json:"-"`
	// Error is what went wrong on the way, for a connection or request
	// that was not refused but did not get through.
	Error string `json:"error,omitempty"`
}

// MarshalJSON writes the duration in milliseconds.
func (r *Record) MarshalJSON() ([]byte, error) {
	type plain Record
	return json.Marshal(struct {
		*plain
		DurationMS int64 `json:"duration_ms"`
	}{(*plain)(r), r.Duration.Milliseconds()})
}

// Log writes records to one writer, a whole line at a time.
type Log struct {
	mu      sync.Mutex
	w       io.Writer
	current func() *config.Config
}

// NewLog makes a Log that redacts surrogates of the current policy, if supplied.
func NewLog(w io.Writer, current func() *config.Config) *Log {
	return &Log{w: w, current: current}
}

// Write writes rec as one line under the current policy.
func (l *Log) Write(rec *Record) { l.WriteFor(rec, nil) }

// WriteFor also redacts surrogates of the policy fixed when a connection began.
func (l *Log) WriteFor(rec *Record, policy *config.Config) {
	var surrogates []string
	if l.current != nil {
		active := l.current()
		surrogates = active.Surrogates()
		if policy == active {
			policy = nil
		}
	}
	if policy != nil {
		previous := policy.Surrogates()
		switch {
		case len(surrogates) == 0:
			surrogates = previous
		case len(previous) > 0:
			surrogates = slices.Concat(previous, surrogates)
			sort.SliceStable(surrogates, func(i, j int) bool {
				return len(surrogates[i]) > len(surrogates[j])
			})
		}
	}
	line := *rec
	line.redact(surrogates)
	b, err := json.Marshal(&line)
	if err != nil {
		return
	}
	b = append(b, '\n')
	l.mu.Lock()
	defer l.mu.Unlock()
	_, _ = l.w.Write(b)
}

func (r *Record) redact(surrogates []string) {
	if len(surrogates) == 0 {
		return
	}
	const marker = "[surrogate]"
	scrub := func(s string, host bool) string {
		for checkingOutput := false; len(s) >= config.MinSurrogate; checkingOutput = true {
			before := len(s)
			for _, value := range surrogates {
				if host {
					value = strings.ToLower(value)
				}
				s = strings.ReplaceAll(s, value, marker)
			}
			if len(s) == before {
				break
			}
			// Inserting a marker can form another match across its boundary.
			if checkingOutput {
				return marker
			}
		}
		return s
	}
	r.Agent = scrub(r.Agent, false)
	r.Host = scrub(r.Host, true)
	r.Addr = scrub(r.Addr, false)
	r.Reason = scrub(r.Reason, false)
	r.Method = scrub(r.Method, false)
	r.Path = scrub(r.Path, false)
	r.QType = scrub(r.QType, false)
	r.Error = scrub(r.Error, false)
}
