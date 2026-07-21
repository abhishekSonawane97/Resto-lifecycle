import { formatINR, paise } from '@resto/shared';

/** Placeholder shell. Phase 0.1 proves the toolchain, not the product. */
export function App() {
  return (
    <main>
      <h1>Order</h1>
      <p>Scaffold only — see IMPLEMENTATION-PLAN.md.</p>
      <p>Shared package linked: {formatINR(paise(45050))}</p>
    </main>
  );
}
