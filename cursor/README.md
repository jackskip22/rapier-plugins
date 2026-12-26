# Rapier - Markdown Editor & Art: Cursor plugin

Rapier is a Markdown editor with art built in. With this plugin your agent writes and revises a document with you on
one page you both edit, draws diagrams whose boxes you move by hand, and paints watercolors that spread, mix and dry.
Keep the result as Markdown, or as one offline HTML file that is the whole editor with your document inside.

Version 1.3.19. MCP server: `https://mcp.rapier.website/door/mcp`. No Rapier account, key or sign-in is needed.

## Write together

Ask: "Create a project plan in Rapier with a diagram whose boxes I can move."

The agent opens a document and gives you its link. Open it, and you both edit the same page. The agent reads the exact
passage before each edit, so it never writes over your typing, and each change it makes is marked. Drag a box in the
diagram or rewrite a line, and the agent reads your change back. Say "Undo that" to reverse the agent's change while
keeping yours. Then: "Give me this as one offline HTML file I can keep editing."

## Paint together

Ask: "Paint a small watercolor sunset over the sea in Rapier and leave room for me to add a boat."

Keep the editor open while it paints: in a chat that shows Rapier, the chat's view paints. Elsewhere, open the editor
link. Watercolor needs WebGPU. The painting is finished when the agent reports it committed. Then pick up the brush
yourself. Without WebGPU the agent gives you the editor link to open in a browser that has it.

Every picture here was made in Rapier: the agent's words and diagram, and the person's moves in Draw.

## What it includes

| Component | Purpose |
|---|---|
| MCP server `rapier` | Eight tools: `open`, `read`, `edit`, `undo`, `show`, `export`, `convert`, `feedback` |
| Rule `rapier.mdc` | When to reach for Rapier, and the short workflow |
| Skill `rapier-editor` | Work together live: documents, Notes, diagrams, drawing, painting, Water, pairing |
| Skill `rapier-html` | An editable offline HTML file, or a page that shows a deliberate comparison |
| Skill `self-contained-markdown` | Portable Markdown that keeps pictures, drawings and layout in one `.md` file |
| Skill `embed-rapier` | Put the Rapier reader or editor inside your own site or app |
| Skill `rapier-sync` | The same notes on every device, in the person's own storage |
| Skill `rapier-jpeg-xl` | Smaller pictures with JPEG XL |
| Skill `free-fonts` | A free sans and a free code font |

## Install

From the marketplace: open **Cursor Settings → Plugins**, search for **Rapier** and choose **Install**.

To test a local copy, copy this folder into Cursor's local plugin directory, then run **Developer: Reload Window**:

```sh
mkdir -p ~/.cursor/plugins/local/rapier
cp -R cursor/. ~/.cursor/plugins/local/rapier/
```

Local plugin imports must be enabled. Copy the files: Cursor skips symlinks to a folder outside its local plugin
directory. An installed marketplace copy with the same name takes precedence. Nothing needs configuring.

## Try it

- "Write my blog post in Rapier with the images embedded so I can keep editing it, then export it as HTML."
- "Make a Mermaid diagram of how our company's data flows, put our report underneath for me to check, then give me a PDF to print for the meeting."
- "Make my document more concise and better structured, and show me each change so I can compare it and undo any one of them."
- "Draw a flowchart of our new plan with boxes I can move around."
- "Paint the first layer of a watercolor garden, then we'll take turns."
- "Turn this Markdown report into a Rapier HTML file my friend can read and edit offline, with no Markdown app installed."

## Requirements and limits

- Live work needs an internet connection and a browser. Downloaded files stay editable offline.
- Painting needs the editor open. Water needs WebGPU. Without it the agent gives you the editor link to open in a
  browser that has it.
- Notes use the store you configured on your own device. The hosted workspace cannot read encrypted Notes and
  reports them as locked or unavailable, not empty. Sync runs only when you ask and can replace files.
- Word, PDF and rendered-page exports need an available editor or renderer. Rapier keeps no copy of a document, and an
  export link works while the document is open. Download your work to keep it.
- The rapier-html and self-contained-markdown skills' local helpers need Node and npm. With the MCP server alone, the agent
  exports the file instead.

## Pair another browser

If the editor link shows a code, tell the agent the code within a minute. It calls `show` with
`target: "pair"` and the code. Then press **Allow** in that browser. Each code works once.

## Other hosts

In a host that accepts a custom MCP server, add one named rapier at
https://mcp.rapier.website/door/mcp. A custom server supplies Rapier's tools and the server's instructions, not these skills or
the rule. Other Agent Plugins clients use the repository root's `plugin.json`, `mcp.json` and `skills/`.
Install one Rapier package in each client.

## Troubleshooting

- Rapier tools missing: check **Customize** lists the `rapier` MCP server and that it is enabled, then start a new chat.
- `editor_not_present`: open the editor link and keep it visible. To pair a browser, use its code as above.

## Privacy, terms and support

The agent sends only the document you share to the hosted workspace. Rapier reaches only that document or the Notes
store you connect. It cannot search other files on your computer, send email or make purchases. No account, no tracking, no ads.
Read [Privacy and terms](PRIVACY.md) (also at https://rapier.website/privacy). License: AGPL-3.0-only.
Questions and problems: https://github.com/jackskip22/rapier-plugins/issues or hello@rapier.website. Feedback: https://rapier.website/feedback. More for agents: [agent guide](https://rapier.website/agents).
