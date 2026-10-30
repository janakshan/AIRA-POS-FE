import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Checkbox,
  Input,
  Label,
  NumberInput,
  Switch,
  Textarea,
} from '@rbp/ui';
import { ImagePlusIcon, MonitorIcon, PlusIcon, Trash2Icon, UploadIcon } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useDisplayOptions } from '../hooks/use-display-options';
import { useOpenCustomerDisplay } from '../hooks/use-open-customer-display';
import { imageToDataUrl } from '../lib/image';
import {
  MAX_IMAGE_BYTES,
  MAX_SLIDES,
  type PromoSlide,
  useDisplaySettings,
} from '../store/display-settings-store';

function FilePicker({
  label,
  onFile,
  icon: Icon = UploadIcon,
}: {
  label: string;
  onFile: (file: File) => Promise<void>;
  icon?: typeof UploadIcon;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  return (
    <>
      <input
        ref={input}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        className="sr-only"
        aria-label={label}
        onChange={async (e) => {
          const file = e.target.files?.[0];
          if (!file) return;
          setBusy(true);
          try {
            await onFile(file);
          } finally {
            setBusy(false);
            e.target.value = '';
          }
        }}
      />
      <Button type="button" variant="outline" loading={busy} onClick={() => input.current?.click()}>
        <Icon /> {label}
      </Button>
    </>
  );
}

/** Second-screen setup for this till: when to open it, idle slides, and the payment QR. */
export function DisplaySettingsCard() {
  const { t } = useTranslation('customerDisplay');
  const s = useDisplaySettings();
  const open = useOpenCustomerDisplay();
  const options = useDisplayOptions();
  const [error, setError] = useState<string | null>(null);
  const ids = {
    auto: useId(),
    welcome: useId(),
    seconds: useId(),
    qr: useId(),
    card: useId(),
    transfer: useId(),
  };

  const load = async (file: File, opts: Parameters<typeof imageToDataUrl>[1]) => {
    setError(null);
    try {
      const url = await imageToDataUrl(file, opts);
      if (url.length > MAX_IMAGE_BYTES) throw new Error('too large');
      return url;
    } catch {
      setError(t('settings.imageError'));
      return null;
    }
  };
  const setSlide = (id: string, patch: Partial<PromoSlide>) =>
    s.update({ slides: s.slides.map((sl) => (sl.id === id ? { ...sl, ...patch } : sl)) });
  const addSlide = (slide: Omit<PromoSlide, 'id'>) =>
    s.update({ slides: [...s.slides, { id: crypto.randomUUID(), ...slide }] });

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <CardTitle className="flex items-center gap-2">
            <MonitorIcon className="size-5" /> {t('settings.title')}
          </CardTitle>
          <CardDescription>{t('settings.hint')}</CardDescription>
        </div>
        <Button variant="outline" disabled={!options.enabled} onClick={() => void open()}>
          {t('open.menu')}
        </Button>
      </CardHeader>
      <CardContent className="space-y-6">
        {!options.enabled && (
          <p className="rounded bg-warning px-3 py-2 text-sm font-medium text-warning-foreground">
            {t('settings.disabled')}
          </p>
        )}
        <div className="flex items-center justify-between gap-4">
          <Label htmlFor={ids.auto} className="flex-col items-start gap-1">
            <span>{t('settings.autoOpen')}</span>
            <span className="text-sm font-normal text-muted-foreground">
              {t('settings.autoOpenHint')}
            </span>
          </Label>
          <Switch
            id={ids.auto}
            checked={s.autoOpen}
            onCheckedChange={(autoOpen) => s.update({ autoOpen })}
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor={ids.welcome}>{t('settings.welcome')}</Label>
          <Input
            id={ids.welcome}
            value={s.welcome}
            maxLength={80}
            placeholder={t('welcome')}
            onChange={(e) => s.update({ welcome: e.target.value })}
          />
        </div>

        <section className="space-y-3">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h3 className="font-medium">{t('settings.slides')}</h3>
              <p className="text-sm text-muted-foreground">
                {t('settings.slidesHint', { max: MAX_SLIDES })}
              </p>
              {!options.showSlides && (
                <p className="mt-1 inline-block rounded bg-warning px-2 py-1 text-sm font-medium text-warning-foreground">
                  {t('settings.turnedOff')}
                </p>
              )}
            </div>
            <div className="flex items-center gap-2">
              <Label htmlFor={ids.seconds} className="text-sm font-normal">
                {t('settings.slideSeconds')}
              </Label>
              <NumberInput
                id={ids.seconds}
                className="w-32"
                value={s.slideSeconds}
                min={2}
                max={60}
                onChange={(v) => v !== null && s.update({ slideSeconds: v })}
              />
            </div>
          </div>
          {s.slides.length > 0 && (
            <ul className="space-y-2">
              {s.slides.map((slide, i) => (
                <li key={slide.id} className="flex items-center gap-3 rounded-lg border p-2">
                  <div className="grid h-14 w-24 shrink-0 place-items-center overflow-hidden rounded bg-muted text-xs text-muted-foreground">
                    {slide.image ? (
                      <img src={slide.image} alt="" className="size-full object-cover" />
                    ) : (
                      t('settings.textOnly')
                    )}
                  </div>
                  <Input
                    aria-label={t('settings.slideText', { n: i + 1 })}
                    placeholder={t('settings.slideTextPlaceholder')}
                    value={slide.text ?? ''}
                    maxLength={120}
                    onChange={(e) => setSlide(slide.id, { text: e.target.value })}
                  />
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={t('settings.removeSlide', { n: i + 1 })}
                    onClick={() => s.update({ slides: s.slides.filter((x) => x.id !== slide.id) })}
                  >
                    <Trash2Icon />
                  </Button>
                </li>
              ))}
            </ul>
          )}
          {s.slides.length < MAX_SLIDES && (
            <div className="flex flex-wrap gap-2">
              <FilePicker
                label={t('settings.addImage')}
                icon={ImagePlusIcon}
                onFile={async (file) => {
                  const image = await load(file, { maxSide: 1280, format: 'jpeg' });
                  if (image) addSlide({ image });
                }}
              />
              <Button variant="outline" onClick={() => addSlide({ text: '' })}>
                <PlusIcon /> {t('settings.addText')}
              </Button>
            </div>
          )}
        </section>

        <section className="space-y-3">
          <div>
            <h3 className="font-medium">{t('settings.qr')}</h3>
            <p className="text-sm text-muted-foreground">{t('settings.qrHint')}</p>
            {!options.showQr && (
              <p className="mt-1 inline-block rounded bg-warning px-2 py-1 text-sm font-medium text-warning-foreground">
                {t('settings.turnedOff')}
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-start gap-4">
            <div className="grid size-36 shrink-0 place-items-center rounded-lg border bg-white p-2">
              {s.qrImage ? (
                <img src={s.qrImage} alt={t('scanToPay')} className="size-full object-contain" />
              ) : s.qrPayload.trim() ? (
                <QRCodeSVG value={s.qrPayload.trim()} size={128} marginSize={0} />
              ) : (
                <span className="text-center text-xs text-muted-foreground">
                  {t('settings.noQr')}
                </span>
              )}
            </div>
            <div className="min-w-0 flex-1 space-y-2">
              <Label htmlFor={ids.qr}>{t('settings.qrPayload')}</Label>
              <Textarea
                id={ids.qr}
                rows={3}
                className="font-mono text-xs"
                value={s.qrPayload}
                disabled={!!s.qrImage}
                onChange={(e) => s.update({ qrPayload: e.target.value })}
              />
              <div className="flex flex-wrap gap-2">
                <FilePicker
                  label={t(s.qrImage ? 'settings.replaceQrImage' : 'settings.uploadQrImage')}
                  onFile={async (file) => {
                    const qrImage = await load(file, { maxSide: 600, format: 'png' });
                    if (qrImage) s.update({ qrImage });
                  }}
                />
                {s.qrImage && (
                  <Button variant="ghost" onClick={() => s.update({ qrImage: '' })}>
                    <Trash2Icon /> {t('settings.removeQrImage')}
                  </Button>
                )}
              </div>
            </div>
          </div>
          <fieldset className="flex flex-wrap gap-6">
            <legend className="mb-2 text-sm text-muted-foreground">{t('settings.qrWhen')}</legend>
            <label htmlFor={ids.transfer} className="flex items-center gap-2">
              <Checkbox
                id={ids.transfer}
                checked={s.qrForTransfer}
                onCheckedChange={(v) => s.update({ qrForTransfer: v === true })}
              />
              {t('methods.BANK_TRANSFER')}
            </label>
            <label htmlFor={ids.card} className="flex items-center gap-2">
              <Checkbox
                id={ids.card}
                checked={s.qrForCard}
                onCheckedChange={(v) => s.update({ qrForCard: v === true })}
              />
              {t('methods.CARD')}
            </label>
          </fieldset>
        </section>

        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
