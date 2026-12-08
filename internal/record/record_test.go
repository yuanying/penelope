package record_test

import (
	"bytes"
	"encoding/json"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/yuanying/penelope/internal/config"
	"github.com/yuanying/penelope/internal/record"
)

func TestARecordIsOneLineOfJSON(t *testing.T) {
	var buf bytes.Buffer
	log := record.NewLog(&buf, nil)
	uid := 1000
	at := time.Date(2026, 11, 14, 9, 0, 0, 0, time.UTC)
	log.Write(&record.Record{
		Time: at, Kind: record.KindHTTP, UID: &uid, Host: "api.example.com",
		Addr: "203.0.113.1", Port: 443, Action: record.Open,
		Method: "GET", Path: "/v1", Status: 200, BytesIn: 10, BytesOut: 2,
		Duration: 1500 * time.Millisecond,
	})
	line := buf.String()
	if strings.Count(line, "\n") != 1 || !strings.HasSuffix(line, "\n") {
		t.Fatalf("not one line: %q", line)
	}
	var got map[string]any
	if err := json.Unmarshal([]byte(line), &got); err != nil {
		t.Fatal(err)
	}
	want := map[string]any{
		"time": "2026-11-14T09:00:00Z", "kind": "http", "uid": 1000.0, "host": "api.example.com",
		"addr": "203.0.113.1", "port": 443.0, "action": "open", "method": "GET", "path": "/v1",
		"status": 200.0, "bytes_in": 10.0, "bytes_out": 2.0, "duration_ms": 1500.0,
	}
	for k, v := range want {
		if got[k] != v {
			t.Errorf("%s = %v, want %v", k, got[k], v)
		}
	}
	for _, k := range []string{"agent", "reason"} {
		if _, ok := got[k]; ok {
			t.Errorf("%s is written though empty", k)
		}
	}
}

func TestUIDZeroIsWrittenAndAnUnknownUIDIsNot(t *testing.T) {
	var buf bytes.Buffer
	log := record.NewLog(&buf, nil)
	root := 0
	log.Write(&record.Record{Kind: record.KindTCP, Action: record.Passthrough, UID: &root})
	log.Write(&record.Record{Kind: record.KindTCP, Action: record.Passthrough})
	lines := strings.Split(strings.TrimSpace(buf.String()), "\n")
	if !strings.Contains(lines[0], `"uid":0`) {
		t.Errorf("UID 0 is not written: %s", lines[0])
	}
	if strings.Contains(lines[1], `"uid"`) {
		t.Errorf("an unknown UID is written: %s", lines[1])
	}
}

func TestRecordsWrittenAtOnceStayWhole(t *testing.T) {
	var buf bytes.Buffer
	log := record.NewLog(&buf, nil)
	var wg sync.WaitGroup
	for range 50 {
		wg.Go(func() {
			log.Write(&record.Record{Kind: record.KindDNS, Host: strings.Repeat("a", 200), Action: record.Passthrough})
		})
	}
	wg.Wait()
	for _, l := range strings.Split(strings.TrimSpace(buf.String()), "\n") {
		if !json.Valid([]byte(l)) {
			t.Fatalf("a broken line: %q", l)
		}
	}
}

func policyWithSurrogates(t *testing.T, surrogates ...string) *config.Config {
	t.Helper()
	yaml := `
listen: {proxy: ["127.0.0.1:0"], dns: ["127.0.0.1:0"]}
ca: {cert: cert.pem, key: key.pem}
hosts:
  - name: api.example.com
    credentials:
`
	for _, surrogate := range surrogates {
		yaml += `      - place: bearer
        surrogate: '` + surrogate + `'
        source: {file: token}
`
	}
	policy, err := config.Parse([]byte(yaml))
	if err != nil {
		t.Fatal(err)
	}
	return policy
}

func TestLogRedactsSurrogatesInEveryFreeTextField(t *testing.T) {
	const surrogate = `Surrogate-Example-"One"`
	policy := policyWithSurrogates(t, surrogate)
	var buf bytes.Buffer
	log := record.NewLog(&buf, func() *config.Config { return policy })
	log.Write(&record.Record{
		Agent: surrogate, Host: strings.ToLower(surrogate) + ".example.com",
		Addr: surrogate, Reason: surrogate, Method: surrogate,
		Path: "/hooks/" + surrogate, QType: surrogate, Error: "message: " + surrogate,
	})

	var got map[string]any
	if err := json.Unmarshal(buf.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	for field, want := range map[string]string{
		"agent": "[surrogate]", "host": "[surrogate].example.com", "addr": "[surrogate]",
		"reason": "[surrogate]", "method": "[surrogate]", "path": "/hooks/[surrogate]",
		"qtype": "[surrogate]", "error": "message: [surrogate]",
	} {
		if got[field] != want {
			t.Errorf("%s = %q, want %q", field, got[field], want)
		}
	}
}

func TestLogRedactsSurrogatesFromBothPoliciesAfterReload(t *testing.T) {
	const oldSurrogate, newSurrogate = "surrogate-before-reload", "surrogate-after-reload"
	oldPolicy := policyWithSurrogates(t, oldSurrogate)
	newPolicy := policyWithSurrogates(t, newSurrogate)
	var buf bytes.Buffer
	log := record.NewLog(&buf, func() *config.Config { return newPolicy })
	log.WriteFor(&record.Record{Path: "/" + oldSurrogate + "/" + newSurrogate}, oldPolicy)

	var got record.Record
	if err := json.Unmarshal(buf.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if got.Path != "/[surrogate]/[surrogate]" {
		t.Errorf("path = %q, want both surrogates redacted", got.Path)
	}
}

func TestLogRedactsTheWholeSurrogateWhenItContainsAnother(t *testing.T) {
	const short = "surrogate-example-0001"
	const long = short + "-extra-tail"
	current := policyWithSurrogates(t, short, long)
	previous := policyWithSurrogates(t, short)
	for name, connection := range map[string]*config.Config{
		"current policy":  current,
		"previous policy": previous,
	} {
		t.Run(name, func(t *testing.T) {
			var buf bytes.Buffer
			log := record.NewLog(&buf, func() *config.Config { return current })
			log.WriteFor(&record.Record{Path: "/" + long}, connection)

			var got record.Record
			if err := json.Unmarshal(buf.Bytes(), &got); err != nil {
				t.Fatal(err)
			}
			if got.Path != "/[surrogate]" {
				t.Errorf("path = %q, want the whole surrogate redacted", got.Path)
			}
		})
	}
}
