//go:build darwin || linux

package agv

import (
	"fmt"
	"os/user"
	"strconv"
	"syscall"
)

// DropPrivileges switches the whole process to the named user and its primary group.
// It is used by the macOS system-wide install, where launchd starts the helper as root so
// it can read its key, and the helper then runs as an unprivileged account. On Linux the
// systemd unit already starts the helper as its own service account, so this is not used.
func DropPrivileges(name string) error {
	if name == "" {
		return nil
	}
	if syscall.Getuid() != 0 {
		return fmt.Errorf("-run-as needs to start as root (running as uid %d)", syscall.Getuid())
	}
	u, err := user.Lookup(name)
	if err != nil {
		return err
	}
	uid, err := strconv.Atoi(u.Uid)
	if err != nil {
		return err
	}
	gid, err := strconv.Atoi(u.Gid)
	if err != nil {
		return err
	}
	if uid == 0 {
		return fmt.Errorf("refusing to run as root")
	}
	if err := syscall.Setgroups([]int{gid}); err != nil {
		return fmt.Errorf("setgroups: %v", err)
	}
	if err := syscall.Setgid(gid); err != nil {
		return fmt.Errorf("setgid: %v", err)
	}
	if err := syscall.Setuid(uid); err != nil {
		return fmt.Errorf("setuid: %v", err)
	}
	if syscall.Getuid() == 0 || syscall.Geteuid() == 0 {
		return fmt.Errorf("still root after setuid")
	}
	return nil
}
