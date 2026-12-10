---
tags: [programming, git]
created: 2026-01-02
---
# Git Basics

Git records snapshots of a project as **commits**. Each commit points to its parent, so history forms
a chain you can inspect, compare and revert.

## The everyday loop

```sh
git status          # what changed?
git add notes.md    # stage a change
git commit -m "Explain the staging area"
```

```mermaid
flowchart LR
  W[Working tree] -- git add --> S[Staging area]
  S -- git commit --> R[(Repository)]
  R -- git checkout --> W
```

> [!note]
> The staging area lets you commit part of your work while keeping other edits for later.

Next: [[Branching Strategies]] explains how teams use branches. #version-control
