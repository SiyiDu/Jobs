# Jobs website

Run these commands in `services/jobs-radar/web`. Prepare the [private UI package](../../../README.md#恢复开发环境) before installing dependencies.

| Command | Purpose |
| --- | --- |
| `npm ci` | Install the locked dependencies. |
| `npm test` | Run website behavior tests with synthetic data. |
| `npm run build` | Generate the shared answer contract, typecheck and rebuild `../jobs_radar/static/`. |
| `npm run test:build` | Check the built website and management entry points for inconsistent or obsolete assets. |

Edit [index.html](index.html), [brand settings](../config/brand.json) and the [source](src/). Each build replaces generated assets.

The service image includes a website built from the same commit. For an independent website update use the [website release procedure](../deploy/RELEASE.md#independent-website-releases). Run release commands from the repository root through `services/jobs-radar/deploy/release.sh` or its documented wrapper.
