package main

import (
	"encoding/binary"
	"encoding/json"
	"io"
	"os"
	"os/exec"
	"testing"
	"time"
)

// The desktop app starts the helper as its sidecar with --serve: it must answer at once, the way it
// answers the browser, without the arguments a browser passes.
func TestServeFlagAnswersHello(t *testing.T) {
	if os.Getenv("HELPER_TEST_MAIN") == "1" {
		os.Args = append([]string{os.Args[0]}, os.Args[len(os.Args)-1])
		main()
		return
	}
	cmd := exec.Command(os.Args[0], "-test.run=TestServeFlagAnswersHello", "--", "--serve")
	cmd.Env = append(os.Environ(),
		"HELPER_TEST_MAIN=1",
		"YOUCLOUD_HELPER_HOME="+t.TempDir(),
		"YOUCLOUD_YTDLP=/nonexistent/yt-dlp",
		"YOUCLOUD_JS_RUNTIME=node:/nonexistent/node",
	)
	in, _ := cmd.StdinPipe()
	out, _ := cmd.StdoutPipe()
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer cmd.Process.Kill()

	hello, _ := json.Marshal(map[string]any{"id": 1, "type": "hello"})
	_ = binary.Write(in, binary.LittleEndian, uint32(len(hello)))
	_, _ = in.Write(hello)

	got := make(chan map[string]any, 1)
	go func() {
		var n uint32
		if binary.Read(out, binary.LittleEndian, &n) != nil {
			return
		}
		body := make([]byte, n)
		if _, err := io.ReadFull(out, body); err != nil {
			return
		}
		var a map[string]any
		_ = json.Unmarshal(body, &a)
		got <- a
	}()
	select {
	case a := <-got:
		value, _ := a["value"].(map[string]any)
		if a["id"] != float64(1) || value["version"] != Version {
			t.Fatalf("hello answered %v, want version %s", a, Version)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("no answer to hello: --serve did not serve")
	}
	_ = in.Close()
}
