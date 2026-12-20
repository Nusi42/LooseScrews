---
name: no-os-config-changes
description: "Never change the machine's OS configuration (scheduled tasks, services, registry, startup items) without asking first"
metadata:
  type: feedback
---

Never change the operating system's configuration on the maintainer's machine without an explicit OK first: no scheduled tasks, services, registry keys, startup entries, environment variables or global settings files. Propose the change and wait.

**Why:** a request to "auto update" a tool was answered by registering a Windows scheduled task unasked; the maintainer objected strongly and it was removed.

**How to apply:** for any wish that implies a recurring or system-level mechanism, list the options (for example a scheduled task, a Claude Code hook, a manual command) and ask which one, before touching anything outside the repository and its work folders.
