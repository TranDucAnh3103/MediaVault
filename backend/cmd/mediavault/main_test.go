package main

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestCLI_BootstrapOwnerOnce(t *testing.T) {
	root := t.TempDir()
	t.Setenv("MEDIAVAULT_DATA_ROOT", root)

	var out, errOut bytes.Buffer
	err := run([]string{"bootstrap-owner", "--password-stdin"}, strings.NewReader("correct-horse-battery-staple\n"), &out, &errOut)
	if err != nil {
		t.Fatalf("first bootstrap-owner CLI failed: %v (stderr=%s)", err, errOut.String())
	}
	if !strings.Contains(out.String(), "owner credentials created") {
		t.Fatalf("unexpected stdout: %q", out.String())
	}

	out.Reset()
	errOut.Reset()
	err = run([]string{"bootstrap-owner", "--password-stdin"}, strings.NewReader("another-valid-password-here\n"), &out, &errOut)
	if err == nil {
		t.Fatal("expected second bootstrap-owner CLI to fail")
	}
}

func TestCLI_BackupSubcommand(t *testing.T) {
	root := t.TempDir()
	t.Setenv("MEDIAVAULT_DATA_ROOT", root)

	var out, errOut bytes.Buffer
	err := run([]string{"bootstrap-owner", "--password-stdin"}, strings.NewReader("correct-horse-battery-staple\n"), &out, &errOut)
	if err != nil {
		t.Fatalf("bootstrap failed: %v", err)
	}

	out.Reset()
	errOut.Reset()
	backupOut := filepath.Join(root, "backups", "manual-snap.db")
	err = run([]string{"backup", "--out", backupOut}, strings.NewReader(""), &out, &errOut)
	if err != nil {
		t.Fatalf("backup CLI failed: %v (stderr=%s)", err, errOut.String())
	}
	if !strings.Contains(out.String(), "manual-snap.db") {
		t.Fatalf("unexpected backup stdout: %q", out.String())
	}
	info, statErr := os.Stat(backupOut)
	if statErr != nil || info.Size() == 0 {
		t.Fatalf("expected non-empty backup file %q (statErr=%v)", backupOut, statErr)
	}
}
