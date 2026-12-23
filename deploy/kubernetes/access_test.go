package kubernetes_test

import (
	"bytes"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"go.yaml.in/yaml/v4"
)

func buildExample(t *testing.T, dir string) []byte {
	t.Helper()
	out, err := exec.Command("go", "tool", "kustomize", "build", dir).CombinedOutput()
	if err != nil {
		t.Fatalf("building the example: %v: %s", err, out)
	}
	return out
}

func TestAccessIsOffAndNotAdvertisedByDefault(t *testing.T) {
	out := string(buildExample(t, example))
	for _, item := range []string{"PENELOPE_ACCESS_AGENT", "/run/penelope/access", "/skills/access/"} {
		if strings.Contains(out, item) {
			t.Errorf("the default overlay includes %s", item)
		}
	}
}

// Build the example as documented: a merge can accidentally share a mount
// with another container or replace the deployment's other connectors.
func TestAccessKeepsTheKeysAndTheConsoleInSeparateContainers(t *testing.T) {
	dir := t.TempDir()
	if err := os.CopyFS(dir, os.DirFS(".")); err != nil {
		t.Fatal(err)
	}
	overlay := filepath.Join(dir, example)
	file := filepath.Join(overlay, "kustomization.yaml")
	body, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	enabled := strings.Replace(string(body), "# - ../components/access", "- ../components/access", 1)
	if err := os.WriteFile(file, []byte(enabled), 0600); err != nil {
		t.Fatal(err)
	}
	type container struct {
		Name   string
		Env    []struct{ Name, Value string }
		Mounts []map[string]string `yaml:"volumeMounts"`
	}
	type pod struct {
		Containers []container
		Init       []container `yaml:"initContainers"`
		Volumes    []struct {
			Name     string
			EmptyDir map[string]string `yaml:"emptyDir"`
		}
	}
	var spec pod
	var connectors map[string]string
	dec := yaml.NewDecoder(bytes.NewReader(buildExample(t, overlay)))
	for {
		var doc struct {
			Kind string
			Data map[string]string
			Spec struct{ Template struct{ Spec pod } }
		}
		if err := dec.Decode(&doc); err == io.EOF {
			break
		} else if err != nil {
			t.Fatal(err)
		}
		if doc.Kind == "ConfigMap" && doc.Data["backend.md"] != "" {
			connectors = doc.Data
		}
		if doc.Kind == "StatefulSet" {
			spec = doc.Spec.Template.Spec
		}
	}
	if !strings.Contains(connectors["access.md"], "/opt/penelope/skills/access/SKILL.md") {
		t.Error("the deployment's connectors do not lead to the access skill")
	}
	backend := map[string]string{}
	mounts := map[string]string{}
	owners := map[string][]string{}
	for _, c := range append(spec.Containers, spec.Init...) {
		if c.Name == "backend" {
			for _, e := range c.Env {
				backend[e.Name] = e.Value
			}
		}
		for _, m := range c.Mounts {
			mounts[m["mountPath"]] = m["name"]
			owners[m["name"]] = append(owners[m["name"]], c.Name)
		}
	}
	dirs := map[string]map[string]string{}
	for _, v := range spec.Volumes {
		dirs[v.Name] = v.EmptyDir
	}
	keys := mounts["/run/penelope/access"]
	if !slices.Equal(owners[keys], []string{"sandbox"}) || dirs[keys]["medium"] != "Memory" || dirs[keys]["sizeLimit"] != "1Mi" {
		t.Errorf("key volume: mounts %v, emptyDir %v", owners[keys], dirs[keys])
	}
	socket := mounts[filepath.Dir(backend["PENELOPE_CONSOLE_SOCKET"])]
	if backend["PENELOPE_ACCESS_AGENT"] == "" || !slices.Equal(owners[socket], []string{"backend"}) || dirs[socket] == nil {
		t.Errorf("access needs a named agent and a backend-only socket; mounts: %v", owners[socket])
	}
}
