## 2026-12-02: hosted-mode task 9.1 Dockerfile and deploy docs
- Kiro features: the spec's requirements, design, and task list named the env vars and run-stage copies; the earlier container-runtime-fix spec gave the temp-dir method for checking the run stage without Docker.
- PBT catches: none.
- Notes: Docker daemon was down, so I rebuilt the run-stage layout in a temp dir (filtered prod install, copied dists) and ran it in hosted mode: /healthz, /, /watch, workspace creation, demo add, approvals, and /mcp/:id allow and deny all worked. CI docker job now also starts the image in hosted mode; not run here.
