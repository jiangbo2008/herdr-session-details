# Session Details

Model, effort and context for your focused [Herdr](https://herdr.dev) terminal, with subscription usage where supported.

<img src="preview.png" width="480" alt="A synthetic session showing its model, reasoning effort, folder, branch, context usage, 5h and weekly allowances, and reset credits in Session Details.">

## Get started

Requires **Node.js 22.19+**, Herdr and `hc` on your PATH.

```sh
git clone https://github.com/filipores/herdr-session-details.git
cd herdr-session-details
node install.mjs pi
herdr-app do mod.open --name session-details
```

Use `claude`, `codex`, or `agy` instead of `pi`, or combine them. Add `--adapters-only` on remote Linux hosts that only need CLI adapters without the Herdr UI mod. Run `/reload` in Pi; restart Claude Code, Codex, or Antigravity CLI after installing. Approve Codex's new hooks if prompted.

The installer backs up changed files and preserves existing status lines. To keep the panel beside your terminal, follow the [sidebar setup](docs/guide.md#sidebar).

## Supported clients

| Client | What it reports |
| --- | --- |
| **Pi** | Model, effort and context for any provider. 5h and weekly usage for Codex and Anthropic OAuth subscriptions. |
| **Claude Code** | Model, effort, context, 5h and weekly usage supplied by its status line. |
| **Codex CLI** | Session-hook metadata and 5h/weekly limits, plus ChatGPT usage with file-backed OAuth credentials. |
| **Antigravity CLI (`agy`)** | Model, effort, context, and 5h/weekly quota for the active model family (`gemini-*` or `3p-*`) via its status line. |

Reset credits are Codex-only. Unsupported limits stay hidden; unavailable values show `—`, not zero.

## Privacy and limits

Adapters publish status metadata to the panel, never chat text or credentials. Subscription checks use read-only provider APIs; credits are never purchased or redeemed.

Tested on macOS. See [compatibility notes](docs/guide.md#compatibility) for verified client versions and remaining limits.

[Setup & troubleshooting](docs/guide.md) · [Rebuild recipe](RECIPE.md) · [Report an issue](https://github.com/filipores/herdr-session-details/issues) · [MIT license](LICENSE)
