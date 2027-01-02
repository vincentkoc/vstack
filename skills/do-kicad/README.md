# do-kicad

Review a KiCad schematic and board together, or verify an edit in an isolated copy.

Give the agent a schematic, its matching PCB and the revision to check. A before-and-after comparison separates existing rule violations from new ones and shows what still needs a physical test.

## Install

```bash
npx skills add vincentkoc/vstack --skill do-kicad -y
```

## Try it in your agent

> `/do-kicad` Check the power board at HEAD. Compare the schematic with the PCB, run ERC and DRC, and show the board render without editing the originals.

[Back to the vstack README](https://github.com/vincentkoc/vstack#readme) · [Skill instructions](SKILL.md)
