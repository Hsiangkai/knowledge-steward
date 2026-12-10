---
tags: [programming, python]
created: 2026-01-04
---
# List Comprehensions

A list comprehension builds a list from another iterable in one expression:

```python
squares = [n * n for n in range(10) if n % 2 == 0]
# [0, 4, 16, 36, 64]
```

Read it left to right as "**this value**, for each item, if a condition holds".

> [!warning] Keep them readable
> If a comprehension needs nested loops and several conditions, a plain `for` loop is often clearer.
