# Providers

Open **Settings → Your AI**. OmniSynth lists the agents it finds and uses the
first one that is signed in. Connect Ditto or OpenRouter and that takes priority
until you choose otherwise.

| Name | Runs | Signed in with | Pays with |
| --- | --- | --- | --- |
| Claude | `claude` | `claude auth login` | Claude plan |
| ChatGPT | `codex` | `codex login` | ChatGPT plan |
| Gemini | `agy` | `agy login` | Google account |
| Cursor | `cursor-agent` | `cursor-agent login` | Cursor plan |
| OpenCode | `opencode` | `opencode auth login` | whatever you set up there |
| Custom agent | any [ACP](https://agentclientprotocol.com) program with HTTP MCP | its own | its own |

**Add another account or agent** creates a second entry: a name, model, program
path, settings folder (`CLAUDE_CONFIG_DIR` or `CODEX_HOME`) and environment
variables such as a gateway URL and key. The format matches T3 Code's provider
instances. Settings are encrypted with the macOS keychain, or your Windows account. The window never
receives a saved secret. OmniSynth asks you to confirm before a new program,
argument, folder or variable is used.

## What an agent can do

The agent gets the same music tools as the built-in producer through a token
that works for one run and only on the studio's MCP endpoint. It cannot start
another generation.

- **Claude** and **ChatGPT** run without file, shell or web tools.
- **Gemini** and **Cursor** have their own tools. OmniSynth approves studio
  tools and refuses every other permission request. They can still read files
  without asking, as they do in a terminal.
- **OpenCode** and **custom agents** follow their own permission settings. If
  they ask OmniSynth for anything, you decide.

Your message, recent chat, the song and any attachments go to the agent you
chose. Images are sent as images. Audio is measured on your computer (tempo, key,
energy) and sent as that description, plus the recording itself when the agent
accepts audio. Files are written only to a temporary folder that is removed
after each run.
