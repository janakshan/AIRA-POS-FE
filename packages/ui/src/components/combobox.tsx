import { CheckIcon, ChevronDownIcon, SearchIcon } from 'lucide-react';
import { Popover as PopoverPrimitive } from 'radix-ui';
import * as React from 'react';
import { cn } from '@rbp/utils';

export interface ComboboxOption {
  value: string;
  label: string;
  /** Muted text after the label (job title, price…); also searched. */
  hint?: string;
  /** Extra words that match the search but aren't shown (code, phone…). */
  keywords?: string;
}

export interface ComboboxProps {
  options: ComboboxOption[];
  value: string;
  onValueChange: (value: string) => void;
  placeholder: string;
  searchPlaceholder: string;
  /** Shown when nothing matches the search. */
  emptyText: string;
  id?: string;
  disabled?: boolean;
  className?: string;
  'aria-invalid'?: boolean;
}

const normalize = (s: string) => s.toLocaleLowerCase().normalize('NFKD');

/**
 * A select you can type into: looks like SelectTrigger, opens a list with a search box on top.
 * Arrow keys move, Enter picks, Escape closes. Use it when the list is long (staff, products).
 */
export function Combobox({
  options,
  value,
  onValueChange,
  placeholder,
  searchPlaceholder,
  emptyText,
  id,
  disabled,
  className,
  'aria-invalid': invalid,
}: ComboboxProps) {
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState('');
  const [active, setActive] = React.useState(0);
  const listId = React.useId();
  const listRef = React.useRef<HTMLUListElement>(null);
  const selected = options.find((o) => o.value === value);

  const matches = React.useMemo(() => {
    const words = normalize(query).split(/\s+/).filter(Boolean);
    if (!words.length) return options;
    return options.filter((o) => {
      const text = normalize(`${o.label} ${o.hint ?? ''} ${o.keywords ?? ''}`);
      return words.every((w) => text.includes(w));
    });
  }, [options, query]);

  const openChange = (next: boolean) => {
    setOpen(next);
    if (next) {
      setQuery('');
      setActive(Math.max(0, options.findIndex((o) => o.value === value)));
    }
  };

  const pick = (option: ComboboxOption | undefined) => {
    if (!option) return;
    onValueChange(option.value);
    setOpen(false);
  };

  // Keep the highlighted option in view while arrowing through a long list.
  React.useEffect(() => {
    if (!open) return;
    listRef.current
      ?.querySelector(`[data-index="${active}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [active, open]);

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    const last = matches.length - 1;
    const moves: Record<string, number> = {
      ArrowDown: Math.min(active + 1, last),
      ArrowUp: Math.max(active - 1, 0),
      Home: 0,
      End: last,
      PageDown: Math.min(active + 8, last),
      PageUp: Math.max(active - 8, 0),
    };
    if (e.key in moves) {
      e.preventDefault();
      setActive(moves[e.key] ?? 0);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      pick(matches[active]);
    }
  };

  return (
    <PopoverPrimitive.Root open={open} onOpenChange={openChange}>
      <PopoverPrimitive.Trigger asChild disabled={disabled}>
        <button
          type="button"
          id={id}
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-invalid={invalid}
          data-placeholder={selected ? undefined : ''}
          className={cn(
            'flex h-10 touch-safe w-full items-center justify-between gap-2 rounded-md border border-input bg-card px-3 py-2 text-left text-sm whitespace-nowrap shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/40 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive data-[placeholder]:text-muted-foreground',
            className,
          )}
        >
          <span className="min-w-0 truncate">
            {selected ? (
              <>
                {selected.label}
                {selected.hint && (
                  <span className="text-muted-foreground"> · {selected.hint}</span>
                )}
              </>
            ) : (
              placeholder
            )}
          </span>
          <ChevronDownIcon aria-hidden className="size-4 shrink-0 opacity-50" />
        </button>
      </PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          align="start"
          sideOffset={4}
          collisionPadding={8}
          className="z-50 flex max-h-[min(22rem,var(--radix-popover-content-available-height))] w-(--radix-popover-trigger-width) min-w-[12rem] flex-col overflow-hidden rounded-md border bg-popover text-popover-foreground shadow-md data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0"
        >
          <div className="relative shrink-0 border-b">
            <SearchIcon
              aria-hidden
              className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
            />
            <input
              autoFocus
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setActive(0);
              }}
              onKeyDown={onKeyDown}
              placeholder={searchPlaceholder}
              aria-label={searchPlaceholder}
              aria-controls={listId}
              aria-activedescendant={matches[active] ? `${listId}-${active}` : undefined}
              className="h-11 w-full bg-transparent pr-3 pl-9 text-sm outline-none placeholder:text-muted-foreground"
            />
          </div>
          <ul ref={listRef} id={listId} role="listbox" className="min-h-0 overflow-y-auto p-1">
            {matches.length === 0 && (
              <li className="px-2 py-3 text-center text-sm text-muted-foreground">{emptyText}</li>
            )}
            {matches.map((o, i) => (
              <li
                key={o.value}
                id={`${listId}-${i}`}
                data-index={i}
                role="option"
                aria-selected={o.value === value}
                data-active={i === active || undefined}
                className="relative flex cursor-default items-center gap-2 rounded-sm py-2 pr-8 pl-2 text-sm select-none pointer-coarse:min-h-11 data-[active]:bg-accent data-[active]:text-accent-foreground"
                onPointerMove={() => setActive(i)}
                onClick={() => pick(o)}
              >
                {/* The name gives way first; the hint (price, job) stays readable on the right. */}
                <span className="min-w-0 flex-1 truncate">{o.label}</span>
                {o.hint && (
                  <span className="shrink-0 text-muted-foreground tabular">{o.hint}</span>
                )}
                {o.value === value && (
                  <CheckIcon aria-hidden className="absolute right-2 size-4" />
                )}
              </li>
            ))}
          </ul>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
