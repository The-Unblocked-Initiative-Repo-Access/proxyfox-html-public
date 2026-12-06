<div align="center">

<img src="icons/icon-512.png" alt="Proxyfox logo" width="140">

# Proxyfox

A Firefox-engine browser that runs inside a web page, connected through WISP relays.

[![Discord](https://img.shields.io/badge/Discord-join-5865F2?logo=discord&logoColor=white)](https://discord.gg/przyfox)

[How it works](#how-it-works) / [Build](#build) / [Privacy and security](#privacy-and-security) / [License](#license)

</div>

---

## Features

- A WebAssembly build of a Firefox engine
- Later launches reuse the stored engine
- New builds download and apply on a later launch (auto-update)
- You can supply your own WISP servers

## Build

```bash
npm install
node svg/make-svg.mjs
```

## Privacy and security

> [!WARNING]
> Read this before using Proxyfox.

- **Relays are third parties.** Your connections pass through them.
- **Follow your network's rules.** You know... if you want to.

## License

See [`LICENSE`](LICENSE) for the full license.

---

<div align="center">

Made by CodedbyZach, zaka13alt and cdrlol

</div>
