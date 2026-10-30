import { cn } from '@rbp/utils';
import { CheckCircle2Icon } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { DisplayCart, DisplayPayment, DisplayState, DisplayThanks } from '../lib/channel';
import { type DisplaySettings, hasPaymentQr } from '../store/display-settings-store';

function Brand({ business, large }: { business: DisplayState['business']; large?: boolean }) {
  if (!business.name && !business.logoText) return null;
  return (
    <div className={cn('flex items-center gap-3', large && 'flex-col gap-5 text-center')}>
      {business.logoText && (
        <span
          className={cn(
            'grid shrink-0 place-items-center rounded-2xl bg-primary font-bold text-primary-foreground',
            large ? 'size-28 text-5xl' : 'size-11 text-lg',
          )}
        >
          {business.logoText}
        </span>
      )}
      <span className={cn('font-semibold', large ? 'text-5xl' : 'text-xl')}>{business.name}</span>
    </div>
  );
}

/** Nothing on sale: greeting, or the shop's promo slides on a loop. */
export function IdleView({
  business,
  settings,
  showSlides = true,
}: {
  business: DisplayState['business'];
  settings: Pick<DisplaySettings, 'welcome' | 'slides' | 'slideSeconds'>;
  /** The owner allows promo slides (SET-001). */
  showSlides?: boolean;
}) {
  const { t } = useTranslation('customerDisplay');
  const slides = showSlides ? settings.slides.filter((s) => s.image || s.text?.trim()) : [];
  const [index, setIndex] = useState(0);
  useEffect(() => {
    if (slides.length < 2) return;
    const id = setInterval(
      () => setIndex((i) => (i + 1) % slides.length),
      Math.max(settings.slideSeconds, 2) * 1000,
    );
    return () => clearInterval(id);
  }, [slides.length, settings.slideSeconds]);
  const welcome = settings.welcome.trim() || t('welcome');

  if (slides.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-10 p-10">
        <Brand business={business} large />
        <p className="text-4xl text-muted-foreground">{welcome}</p>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <div className="relative min-h-0 flex-1">
        {slides.map((slide, i) => (
          <div
            key={slide.id}
            aria-hidden={i !== index % slides.length}
            className={cn(
              'absolute inset-0 flex flex-col items-center justify-center gap-6 p-8 transition-opacity duration-1000',
              i === index % slides.length ? 'opacity-100' : 'opacity-0',
            )}
          >
            {slide.image && (
              <img
                src={slide.image}
                alt=""
                className={cn('min-h-0 w-full object-contain', slide.text ? 'flex-1' : 'h-full')}
              />
            )}
            {slide.text?.trim() && (
              <p
                className={cn(
                  'text-center font-semibold',
                  slide.image ? 'text-3xl' : 'text-6xl leading-tight',
                )}
              >
                {slide.text}
              </p>
            )}
          </div>
        ))}
      </div>
      <footer className="flex shrink-0 items-center justify-between gap-4 border-t bg-card px-8 py-4">
        <Brand business={business} />
        <span className="text-xl text-muted-foreground">{welcome}</span>
      </footer>
    </div>
  );
}

function TotalsPanel({ cart, children }: { cart: DisplayCart; children?: React.ReactNode }) {
  const { t } = useTranslation('customerDisplay');
  return (
    <aside className="flex w-[40%] max-w-xl shrink-0 flex-col border-l bg-card">
      <dl className="space-y-3 p-8 text-2xl">
        <div className="flex justify-between gap-4">
          <dt className="text-muted-foreground">
            {t('subtotal')} · {t('items', { count: cart.itemCount })}
          </dt>
          <dd className="tabular-nums">{cart.subtotal}</dd>
        </div>
        {cart.rows.map((row, i) => (
          <div key={i} className="flex justify-between gap-4">
            <dt className="text-muted-foreground">{row.label}</dt>
            <dd className="tabular-nums">{row.amount}</dd>
          </div>
        ))}
      </dl>
      <div className="mt-auto bg-primary p-8 text-primary-foreground">
        <p className="text-2xl opacity-90">{t('total')}</p>
        <p className="text-6xl font-bold tabular-nums" data-testid="display-total">
          {cart.total}
        </p>
      </div>
      {children}
    </aside>
  );
}

/** The sale being rung up: lines on the left, a big total on the right. */
export function CartLinesView({
  cart,
  business,
}: {
  cart: DisplayCart;
  business: DisplayState['business'];
}) {
  const { t } = useTranslation('customerDisplay');
  const focused = useRef<HTMLLIElement>(null);
  useEffect(() => {
    focused.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [cart.focusId, cart.lines.length]);
  const focusId = cart.focusId ?? cart.lines.at(-1)?.id;

  if (cart.itemsHidden) {
    return (
      <div className="flex h-full">
        <section className="flex min-w-0 flex-1 flex-col items-center justify-center gap-8 p-10 text-center">
          <Brand business={business} large />
          <p className="text-4xl text-muted-foreground">{t('yourOrder')}</p>
          <p className="text-3xl font-semibold">{t('items', { count: cart.itemCount })}</p>
        </section>
        <TotalsPanel cart={cart} />
      </div>
    );
  }

  return (
    <div className="flex h-full">
      <section className="flex min-w-0 flex-1 flex-col">
        <header className="flex shrink-0 items-center justify-between gap-4 border-b bg-card px-8 py-4">
          <Brand business={business} />
          <span className="text-xl text-muted-foreground">{t('yourOrder')}</span>
        </header>
        <ul className="min-h-0 flex-1 divide-y overflow-y-auto">
          {cart.lines.map((line) => (
            <li
              key={line.id}
              ref={line.id === focusId ? focused : undefined}
              className={cn(
                'flex items-start gap-6 px-8 py-5 transition-colors',
                line.id === focusId && 'bg-primary/10',
              )}
            >
              <span className="w-16 shrink-0 text-2xl font-semibold tabular-nums">
                {line.quantity}×
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-2xl font-medium break-words">{line.name}</span>
                <span className="block text-lg text-muted-foreground tabular-nums">
                  {line.unitPrice}
                  {line.note && <> · {line.note}</>}
                </span>
              </span>
              <span className="shrink-0 text-2xl font-semibold tabular-nums">{line.total}</span>
            </li>
          ))}
        </ul>
      </section>
      <TotalsPanel cart={cart} />
    </div>
  );
}

/** The cashier is taking payment: amount due, cash received, change, and a QR to scan. */
export function PaymentView({
  payment,
  cart,
  business,
  settings,
  allowQr = true,
}: {
  payment: DisplayPayment;
  cart: DisplayCart;
  business: DisplayState['business'];
  settings: Pick<DisplaySettings, 'qrPayload' | 'qrImage' | 'qrForCard' | 'qrForTransfer'>;
  /** The owner allows the payment QR (SET-001). */
  allowQr?: boolean;
}) {
  const { t } = useTranslation('customerDisplay');
  const showQr =
    allowQr &&
    hasPaymentQr(settings) &&
    ((payment.method === 'BANK_TRANSFER' && settings.qrForTransfer) ||
      (payment.method === 'CARD' && settings.qrForCard));

  return (
    <div className="flex h-full flex-col">
      <header className="flex shrink-0 items-center justify-between gap-4 border-b bg-card px-8 py-4">
        <Brand business={business} />
        <span className="text-xl text-muted-foreground">{t(`methods.${payment.method}`)}</span>
      </header>
      <div className="flex min-h-0 flex-1 items-center justify-center gap-16 p-10">
        <div className="space-y-8">
          <div>
            <p className="text-3xl text-muted-foreground">{t('amountDue')}</p>
            <p className="text-7xl font-bold tabular-nums" data-testid="display-due">
              {payment.total}
            </p>
            <p className="mt-2 text-xl text-muted-foreground">
              {t('items', { count: cart.itemCount })}
            </p>
          </div>
          {payment.tendered && (
            <div>
              <p className="text-2xl text-muted-foreground">{t('tendered')}</p>
              <p className="text-5xl font-semibold tabular-nums">{payment.tendered}</p>
            </div>
          )}
          {payment.change && (
            <div className="rounded-2xl bg-primary px-8 py-5 text-primary-foreground">
              <p className="text-2xl opacity-90">{t('change')}</p>
              <p className="text-6xl font-bold tabular-nums" data-testid="display-change">
                {payment.change}
              </p>
            </div>
          )}
        </div>
        {showQr && (
          <figure className="flex flex-col items-center gap-4">
            <div className="rounded-2xl bg-white p-5 shadow-sm">
              {settings.qrImage ? (
                <img
                  src={settings.qrImage}
                  alt={t('scanToPay')}
                  className="size-72 object-contain"
                />
              ) : (
                <QRCodeSVG
                  value={settings.qrPayload.trim()}
                  size={288}
                  marginSize={0}
                  title={t('scanToPay')}
                />
              )}
            </div>
            <figcaption className="text-2xl font-medium">{t('scanToPay')}</figcaption>
          </figure>
        )}
      </div>
    </div>
  );
}

/** Sale paid: thank the customer and show their change. */
export function ThanksView({
  thanks,
  business,
}: {
  thanks: DisplayThanks;
  business: DisplayState['business'];
}) {
  const { t } = useTranslation('customerDisplay');
  return (
    <div className="flex h-full flex-col items-center justify-center gap-8 p-10 text-center">
      <CheckCircle2Icon className="size-28 text-primary" aria-hidden />
      <p className="text-6xl font-bold">{t('thanks')}</p>
      <p className="text-3xl text-muted-foreground tabular-nums">
        {t('paid')}: {thanks.total}
      </p>
      {thanks.change && (
        <div className="rounded-2xl bg-primary px-10 py-6 text-primary-foreground">
          <p className="text-2xl opacity-90">{t('change')}</p>
          <p className="text-6xl font-bold tabular-nums">{thanks.change}</p>
        </div>
      )}
      <p className="text-2xl text-muted-foreground">
        {business.name ? t('comeAgainAt', { name: business.name }) : t('comeAgain')}
      </p>
    </div>
  );
}
