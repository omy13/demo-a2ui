import { Component, OnDestroy, OnInit, signal, inject } from '@angular/core';
import { SurfaceComponent, A2uiRendererService } from '@a2ui/angular/v0_9';

@Component({
  selector: 'app-root',
  imports: [SurfaceComponent],
  templateUrl: './app.html',
  styleUrl: './app.css',
})
export class App implements OnInit, OnDestroy {
  private readonly renderer = inject(A2uiRendererService);
  private es: EventSource | null = null;

  protected readonly connected    = signal(false);
  protected readonly messageCount = signal(0);
  protected readonly surfaceReady = signal(false);

  ngOnInit(): void {
    // EventSource is a browser API — skip during SSR.
    if (typeof window === 'undefined') return;

    this.es = new EventSource('/api/a2ui/stream');

    this.es.addEventListener('open', () => this.connected.set(true));
    this.es.addEventListener('error', () => this.connected.set(false));

    this.es.addEventListener('message', (evt) => {
      try {
        const msg = JSON.parse((evt as MessageEvent).data);
        this.renderer.processMessages([msg]);
        this.messageCount.update((c) => c + 1);

        const surface = this.renderer.surfaceGroup.getSurface('main');
        this.surfaceReady.set(!!surface);
      } catch {
        // Ignore malformed messages.
      }
    });
  }

  ngOnDestroy(): void {
    this.es?.close();
    this.es = null;
  }
}
