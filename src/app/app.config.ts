import { ApplicationConfig, inject, Injector, provideBrowserGlobalErrorListeners } from '@angular/core';
import { provideClientHydration, withEventReplay } from '@angular/platform-browser';
import { A2UI_RENDERER_CONFIG, A2uiRendererService, BasicCatalog, provideMarkdownRenderer } from '@a2ui/angular/v0_9';
import type { A2uiClientAction } from '@a2ui/web_core/v0_9';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideClientHydration(withEventReplay()),
    A2uiRendererService,
    provideMarkdownRenderer(),
    {
      provide: A2UI_RENDERER_CONFIG,
      useFactory: () => {
        // Inject Injector (not A2uiRendererService directly) to break the circular dep:
        // A2uiRendererService → A2UI_RENDERER_CONFIG → A2uiRendererService
        // A2uiRendererService is resolved lazily only when an action fires.
        const injector = inject(Injector);
        return {
          catalogs: [new BasicCatalog()],
          actionHandler: (action: A2uiClientAction) => {
            const renderer = injector.get(A2uiRendererService);
            const surface = renderer.surfaceGroup.getSurface('main');
            const dataModel = (surface as any)?.dataModel?.data ?? {};

            fetch('/api/a2ui/action', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ ...action, dataModel }),
            }).catch(() => {});
          },
        };
      },
    },
  ],
};
