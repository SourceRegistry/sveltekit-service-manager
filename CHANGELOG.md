# [3.3.0](https://github.com/SourceRegistry/sveltekit-service-manager/compare/v3.2.0...v3.3.0) (2026-12-01)


### Features

* **router:** accept schemas and openapi docs in USE ([45ad7c5](https://github.com/SourceRegistry/sveltekit-service-manager/commit/45ad7c5bac172bab8b8aee5e3c86f5ac09710fe5))

# [3.2.0](https://github.com/SourceRegistry/sveltekit-service-manager/compare/v3.1.1...v3.2.0) (2026-11-28)


### Bug Fixes

* **openapi:** make gateway documents opt-in and address review findings ([571ca83](https://github.com/SourceRegistry/sveltekit-service-manager/commit/571ca832d557ba2546730394e5ef4ba915d240dd))


### Features

* **openapi:** route docs, gateway-served documents and a Vite option ([6356666](https://github.com/SourceRegistry/sveltekit-service-manager/commit/6356666e574c1fa2795fbe8f6dd3999967eaeaf0))

## [3.1.1](https://github.com/SourceRegistry/sveltekit-service-manager/compare/v3.1.0...v3.1.1) (2026-11-28)


### Bug Fixes

* **router:** answer with a Response thrown by a route handler ([55c7897](https://github.com/SourceRegistry/sveltekit-service-manager/commit/55c7897c8a2ee6e89ba73c2581434c641ce5187b))

# [3.1.0](https://github.com/SourceRegistry/sveltekit-service-manager/compare/v3.0.0...v3.1.0) (2026-11-21)


### Bug Fixes

* **client:** reject with ServiceError, preserve non-JSON bodies, decode action data ([188d87d](https://github.com/SourceRegistry/sveltekit-service-manager/commit/188d87d710f4748728ed3b1d3d9aeca272f55f82))
* **router:** URI-decode route params like SvelteKit ([0d4348f](https://github.com/SourceRegistry/sveltekit-service-manager/commit/0d4348f88ee8ebd1264769cdac55db5885fbb0a8))
* service HMR under SvelteKit 3 / Vite 8 ([852d9ee](https://github.com/SourceRegistry/sveltekit-service-manager/commit/852d9eeb8c95ceecb9577f0a872f9d6ec518aaba))
* **vite:** don't rewrite generated types on CRLF checkouts ([034806d](https://github.com/SourceRegistry/sveltekit-service-manager/commit/034806dea435ce3c79492e3e0aa3e348e79864b5))


### Features

* **client:** end-to-end typed service methods ([92722a3](https://github.com/SourceRegistry/sveltekit-service-manager/commit/92722a3ef449b6fdfa2bf5ef0388475dc17b27d9))
* fallback endpoint handler and use:enhance-compatible actions ([087253e](https://github.com/SourceRegistry/sveltekit-service-manager/commit/087253e883b3546fcfc0c951f904d79059f81b8b))
* **openapi:** generate OpenAPI 3.1 documents from service routers ([7ae10bf](https://github.com/SourceRegistry/sveltekit-service-manager/commit/7ae10bfb6cac6b491fb20e89ec4c3f8f3a236549))
* options-object gateway API and ergonomic aliases ([c1f64d8](https://github.com/SourceRegistry/sveltekit-service-manager/commit/c1f64d86e99854ae3848f53a5f225afd86193aac))
* registerService() resolves to the exact service type, add ServiceManager.Get() ([e43aa9b](https://github.com/SourceRegistry/sveltekit-service-manager/commit/e43aa9b57f421a2ee90c847e34a95e93cc63e828))
* router.request() test helper and ServiceManager.Reset() ([c88df08](https://github.com/SourceRegistry/sveltekit-service-manager/commit/c88df0816af3fa874d5957e6f9e92a472b4ebaff))
* **router:** param matchers, SvelteKit optional param semantics, HEAD fallback ([b98c985](https://github.com/SourceRegistry/sveltekit-service-manager/commit/b98c985011880c5e9302c857ab0d4d50bf22aac4))
* **router:** Standard Schema validation, typed route map, plain return values ([2382562](https://github.com/SourceRegistry/sveltekit-service-manager/commit/2382562ccdce0eec9123501565d7e1ca1e472bb5))
* **router:** typed context with derive() ([fb38d06](https://github.com/SourceRegistry/sveltekit-service-manager/commit/fb38d06ef5f09d9a5104135484364e6f3a10e2ff))
* **vite:** service auto-registration and generated App.Services types ([2eedac8](https://github.com/SourceRegistry/sveltekit-service-manager/commit/2eedac87a3167df03cd9572d0d79cc79dd21ceb0))

# [3.0.0](https://github.com/SourceRegistry/sveltekit-service-manager/compare/v2.1.0...v3.0.0) (2026-11-15)


* feat!: migrate to SvelteKit 3 ([e1383c9](https://github.com/SourceRegistry/sveltekit-service-manager/commit/e1383c9ae3c8712a77de6cd3b83bb1294e119143)), closes [#lib](https://github.com/SourceRegistry/sveltekit-service-manager/issues/lib)


### BREAKING CHANGES

* requires @sveltejs/kit ^3.0.0, svelte ^5.57.1 and
Node >=22.17. @sveltejs/kit is now a declared peer dependency.
PUBLIC_SERVICE_ENTRYPOINT must be declared (public: true) in the
consuming app's src/env.ts, otherwise the client falls back to
/api/v1/services. HttpError responses from the standalone Server now
include `status` in the JSON body, following Kit 3's App.Error shape.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>

# [2.1.0](https://github.com/SourceRegistry/sveltekit-service-manager/compare/v2.0.7...v2.1.0) (2026-07-21)


### Features

* **router:** add ServiceRouter.Local() for catch-all-mounted routers ([fd12630](https://github.com/SourceRegistry/sveltekit-service-manager/commit/fd12630dda04f056b74f3ed80332f47b2caf21d7))

## [2.0.7](https://github.com/SourceRegistry/sveltekit-service-manager/compare/v2.0.6...v2.0.7) (2026-07-13)


### Bug Fixes

* access collision on routes ([5061389](https://github.com/SourceRegistry/sveltekit-service-manager/commit/5061389b25da7acaea8d4d4a78296f5c9dfd1c5d))

## [2.0.6](https://github.com/SourceRegistry/sveltekit-service-manager/compare/v2.0.5...v2.0.6) (2026-07-09)


### Bug Fixes

* align middleware generics with sveltekit-enhance for interop ([d994347](https://github.com/SourceRegistry/sveltekit-service-manager/commit/d99434766028ae905995f4acfabfb95164f89e59))

## [2.0.5](https://github.com/SourceRegistry/sveltekit-service-manager/compare/v2.0.4...v2.0.5) (2026-06-23)


### Bug Fixes

* close HMR reload gap that caused spurious 403s on service routes ([39ae601](https://github.com/SourceRegistry/sveltekit-service-manager/commit/39ae601d612334ebfd790bc4ede6ae7a34f61c0d))

## [2.0.4](https://github.com/SourceRegistry/sveltekit-service-manager/compare/v2.0.3...v2.0.4) (2026-05-19)


### Bug Fixes

* added url() method to client Service module so also a full url can be obtained to the service route ([603509c](https://github.com/SourceRegistry/sveltekit-service-manager/commit/603509c27748d83adb867776e006d7d6ddeba092))

## [2.0.3](https://github.com/SourceRegistry/sveltekit-service-manager/compare/v2.0.2...v2.0.3) (2026-05-17)


### Bug Fixes

* pipeline ([099b895](https://github.com/SourceRegistry/sveltekit-service-manager/commit/099b895d6e6da8ace463a291232c3032418f7eb1))

## [2.0.2](https://github.com/SourceRegistry/sveltekit-service-manager/compare/v2.0.1...v2.0.2) (2026-05-17)


### Bug Fixes

* pipeline and docs ([754fd54](https://github.com/SourceRegistry/sveltekit-service-manager/commit/754fd54ba9b08b4eba9f7a4ed62a7b372915a1cb))

## [2.0.1](https://github.com/SourceRegistry/sveltekit-service-manager/compare/v2.0.0...v2.0.1) (2026-05-17)


### Bug Fixes

* pipeline and docs ([96e65f5](https://github.com/SourceRegistry/sveltekit-service-manager/commit/96e65f553c0b33e88faf6e62e00b331a92a71fbc))

# [2.0.0](https://github.com/SourceRegistry/sveltekit-service-manager/compare/v1.3.1...v2.0.0) (2026-05-17)


* feat!: harden service manager for production ([5676d0e](https://github.com/SourceRegistry/sveltekit-service-manager/commit/5676d0ec4e2bb8dcb28d8f9fd400832be4ec8e72))


### BREAKING CHANGES

* Runtime support now requires Node.js ^20.19.0, ^22.12.0, or >=24.0.0. The Node HTTP adapter now applies stricter host/origin handling and safer cookie defaults for production use.

## [1.3.1](https://github.com/SourceRegistry/sveltekit-service-manager/compare/v1.3.0...v1.3.1) (2026-05-06)


### Bug Fixes

* deprecated guard in favor of context property. guard will stay until next major release ([2d516ce](https://github.com/SourceRegistry/sveltekit-service-manager/commit/2d516cec87bdca1434dd3113c925c0d80fb19b8c))

# [1.3.0](https://github.com/SourceRegistry/sveltekit-service-manager/compare/v1.2.0...v1.3.0) (2026-03-28)


### Features

* **router:** add client side service route method option to includeSearchParams ([d09eff5](https://github.com/SourceRegistry/sveltekit-service-manager/commit/d09eff5460c3fa05f3fc8bbdf96eabf7de9bd347))

# [1.2.0](https://github.com/SourceRegistry/sveltekit-service-manager/compare/v1.1.2...v1.2.0) (2026-02-25)


### Features

* **router:** add pre/post hooks and production HTTP method handling ([2b2123e](https://github.com/SourceRegistry/sveltekit-service-manager/commit/2b2123ee6da976ba65fd284963c09fc74b7e4319))

## [1.1.2](https://github.com/SourceRegistry/sveltekit-service-manager/compare/v1.1.1...v1.1.2) (2026-01-24)


### Bug Fixes

* export server definitions as standard import client via /client ([6769a46](https://github.com/SourceRegistry/sveltekit-service-manager/commit/6769a4662898a89a555173b09bdc83ba6ae0335f))

## [1.1.1](https://github.com/SourceRegistry/sveltekit-service-manager/compare/v1.1.0...v1.1.1) (2026-01-04)


### Bug Fixes

* allow hot module reload linking in service object ([8ba19f6](https://github.com/SourceRegistry/sveltekit-service-manager/commit/8ba19f6ee182467781b6c20b42e9fda42f4a9c68))

# [1.1.0](https://github.com/SourceRegistry/sveltekit-service-manager/compare/v1.0.2...v1.1.0) (2026-01-04)


### Features

* allow hot module reload linking in service object ([7c810b9](https://github.com/SourceRegistry/sveltekit-service-manager/commit/7c810b93a3f9cb3ed0775cd511297a70eb9a3d60))

## [1.0.2](https://github.com/SourceRegistry/sveltekit-service-manager/compare/v1.0.1...v1.0.2) (2026-01-03)


### Bug Fixes

* description in package.json ([394a9d6](https://github.com/SourceRegistry/sveltekit-service-manager/commit/394a9d6b7b2f86b1e365649972c5b76aa3888f16))

## [1.0.1](https://github.com/SourceRegistry/sveltekit-service-manager/compare/v1.0.0...v1.0.1) (2026-01-03)


### Bug Fixes

* update docs actions ([bb596eb](https://github.com/SourceRegistry/sveltekit-service-manager/commit/bb596ebe0690140f8719644a9feda2e6a7a3cc39))

# 1.0.0 (2026-01-03)


### Features

* added tests and GitHub actions ([aecf9b1](https://github.com/SourceRegistry/sveltekit-service-manager/commit/aecf9b197571ed8e4bed32865fc6f7bf6c582bc8))
