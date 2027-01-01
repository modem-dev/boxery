## [Unreleased]

### Added

- The VM list says who used each VM last: the session, as a link, else who leased or made it. Point at a VM, or press its name, for when, and for the rest that is known.
- Boxery records which session made a VM, and the list names it. This needs a Boxery newer than 0.13.0 on this device and on the host.
- Boxery's settings, under **Boxery** in a place's Settings and behind the gear in the VM list. Choose a **Host for heavy work**, everywhere or for one project or session, and agents are told to run installs, builds, tests and browsers in VMs there. Until you choose one, nothing changes.
- For the VMs agents make on that host: when they may make one, how long to wait for a pool VM first, and after how many days stopped to delete theirs.
- A host that can't be checked says why, and offers what can help: **Reconnect** when Tailscale wants a new sign-in, else **Try again**. Once you have signed in, or the host is back online, it is checked again by itself.

### Changed

- The VM list shows many more VMs before it scrolls: one line each, as tall as the window allows, with signs for free, leased, running and off.

## [0.1.0]

### Added

- Boxery VM status below the message box.
