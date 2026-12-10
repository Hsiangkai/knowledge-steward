---
tags: [programming, git]
created: 2026-01-03
---
# Branching Strategies

Branches are cheap pointers to commits, so teams use them freely. Two common styles:

| Style | Idea | Good for |
|---|---|---|
| Trunk-based | Short-lived branches merged daily | Fast-moving teams with good tests |
| Git flow | Long-lived `develop` and release branches | Scheduled releases |

Whatever the style, small commits with clear messages make history useful. See [[Git Basics]] for the
commands. #version-control
