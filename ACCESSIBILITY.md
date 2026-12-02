# Accessibility

## Commitment

OpenCode-Unlimited is a command-line tool. That makes most of the accessibility
work the terminal's job, but the tool still has to stay out of the way:

- **No mouse required.** Every command, flag, and confirmation is keyboard-only.
- **No timed interactions.** Nothing auto-dismisses, and nothing waits for a
  keypress you might miss.
- **No animation.** The CLI does not move, flash, or redraw.
- **Color is never the only signal.** Status lines start with `[+]`, `[!]`, or
  `[x]`, and the words around them say what happened.
- **Color can be turned off.** The Node build disables ANSI color when output is
  piped or when `NO_COLOR` is set. The PowerShell build uses
  `Write-Host -ForegroundColor`; PowerShell 7 users can set
  `$PSStyle.OutputRendering = 'PlainText'`, and any terminal can be themed.
- **Plain text output.** The Node build writes ASCII text with no box drawing and
  no emoji. Color is optional and off by default when output is not a terminal.
- **Scriptable.** Every command exits with a status code, and the main flows do
  not prompt for input, so they can be driven by a script or an assistive
  automation layer.

## Supported environments

| Environment | Status |
|---|---|
| Linux terminal | Supported |
| macOS Terminal, iTerm2 | Supported |
| Windows Terminal, PowerShell 5.1 and 7 | Supported |
| Terminals without ANSI color | Supported; output is plain |
| `TERM=dumb` | Supported; color is disabled |
| Screen readers that read terminal output | Expected to work; not formally tested |
| High-contrast terminal themes | Supported; the tool sets foreground colors only and never paints a background |
| SSH sessions | Supported; the WARP engine still needs a local WARP client |

The README itself is plain GitHub-flavored Markdown with HTML tables. Every
badge has alt text. The one Mermaid diagram is a summary of the prose around it,
so no information is available only in the diagram.

## Known limitations

- **English only.** There is no localization layer. Error messages are written
  in English.
- **Technical vocabulary.** Messages assume you know what an egress block, a
  proxy, and a tunnel are. The README defines them, but the CLI does not.
- **No audio or haptic feedback.** Status is text only.
- **`watch` output is line-based.** A long-running watcher prints new lines as
  they happen. A screen reader will read them in order, but there is no
  summarised mode.
- **Windows color is not auto-disabled.** The PowerShell build colors output
  even when redirected. Use `$PSStyle.OutputRendering = 'PlainText'` or your
  terminal's settings.
- **Progress is not announced separately.** A slow operation prints its steps as
  normal lines rather than updating a single status line, which is friendlier to
  screen readers but produces more output.

## Reporting a barrier

If something in the CLI or the documentation blocks you:

1. Open an issue with the **accessibility** label:
   https://github.com/SofyanEkaFebriyanto/opc-ulmt/issues/new
2. Describe the barrier, the assistive technology you use, and the command that
   triggered it.
3. If the issue tracker itself is a barrier, email
   **sofyanekafebriyanto@gmail.com** with `ACCESSIBILITY` in the subject.

Accessibility reports are treated as bugs, not feature requests.
