// The signature element: order-to-delivery drawn as a printer's density step wedge,
// each stage a deeper tint of process cyan.
import type { OrderStatus } from '@plantline/shared';
import { Link } from 'react-router';
import { humanise } from './format';

export const STAGES = ['draft', 'confirmed', 'allocated', 'shipped', 'delivered'] as const;

/** Dashboard form: how many orders sit at each stage, each linking to that list. */
export function Pipeline({ counts }: { counts: { status: OrderStatus; count: number }[] }) {
  return (
    <ol className="wedge" aria-label="Orders by stage">
      {STAGES.map((stage, step) => (
        <li key={stage} data-step={step}>
          <Link to={`/orders?status=${stage}`}>
            <strong>{counts.find((c) => c.status === stage)?.count ?? 0}</strong>
            <span>{humanise(stage)}</span>
          </Link>
        </li>
      ))}
    </ol>
  );
}

/** Order form: how far this one order has got. */
export function Progress({ status }: { status: OrderStatus }) {
  if (status === 'cancelled') {
    return <p className="notice">This order was cancelled. Its reservations were released.</p>;
  }
  const current = STAGES.indexOf(status);
  return (
    <ol className="wedge wedge-progress" aria-label="Order progress">
      {STAGES.map((stage, step) => (
        <li
          key={stage}
          data-step={step <= current ? step : undefined}
          aria-current={step === current ? 'step' : undefined}
        >
          <span>{humanise(stage)}</span>
        </li>
      ))}
    </ol>
  );
}
