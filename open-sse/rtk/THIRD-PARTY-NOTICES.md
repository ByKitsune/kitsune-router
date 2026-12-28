# Token Saver component notices

**Local modifications.** Kitsune Router adapts the filters and prompt projections to provider-specific request bodies. Its gateway also controls exclusions for named combos. These integration choices are local, not claims about the upstream releases. [Component versions and source comparison](../../docs/audit/2026-12-12-token-saver-components.md) · [Operator controls](../../docs/OPERATIONS.md#token-saver-scope)

The RTK-inspired JavaScript filters are modified adaptations of work from the RTK contributors under the Apache License, Version 2.0. [RTK source and license](https://github.com/rtk-ai/rtk/blob/b3693b49c56ce2bf8d6529600a8a586345a6f226/LICENSE)

The Caveman-inspired prompt projection is a modified adaptation under the Apache License, Version 2.0.

Caveman. Copyright 2026 Julius Brussee.

Before Caveman 3.0.0, the parts of the repository outside the Engine-linked runtime were licensed under the MIT License. Contributions made to those parts before 3.0.0 were received under the MIT License and remain available under it. [Caveman attribution](https://github.com/JuliusBrussee/caveman/blob/35c0b3066f039a5e49f07faec2585270da15e37f/NOTICE) · [Caveman pre-3.0.0 MIT license](https://github.com/JuliusBrussee/caveman/blob/35c0b3066f039a5e49f07faec2585270da15e37f/LICENSE-MIT)

The full [Apache License, Version 2.0](LICENSE-APACHE-2.0) accompanies these adaptations.

## Gateway integration

The [request and tool translation notes](../../docs/audit/2026-12-28-upstream-reconciliation.md#translation-and-tools) describe the gateway's treatment of tool arguments, partial replies and native state. Those protocol decisions belong to Kitsune Router, independently of the filter versions and licenses recorded here.

## MIT license notices

The Ponytail-inspired prompt projection is a modified adaptation. [Original Ponytail MIT license](https://github.com/DietrichGebert/ponytail/blob/4b36f09c2754e7663f93afe1ee8b79b684e59356/LICENSE)

```text
MIT License

Copyright (c) 2026 DietrichGebert
Copyright (c) 2026 Julius Brussee (Caveman pre-3.0.0 MIT contributions)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
