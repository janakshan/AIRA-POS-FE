import { Combobox } from '@rbp/ui';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocationEmployees } from '../api/queries';

/**
 * A-398: food taken back from the kitchen (or a prepared item) eaten by staff is recorded as a
 * staff meal for this employee. Optional: left empty, it goes to `fallback` (the server's default).
 */
export function WhoAteIt({
  locationId,
  value,
  onValueChange,
  fallback,
}: {
  locationId: string;
  value: string;
  onValueChange: (employeeId: string) => void;
  /** Who it goes to when nobody is picked, e.g. "The manager who approves". */
  fallback: string;
}) {
  const { t } = useTranslation('staff');
  const id = useId();
  const employees = useLocationEmployees(locationId);
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="text-sm font-medium">
        {t('whoAteIt.label')}
      </label>
      <Combobox
        id={id}
        value={value}
        onValueChange={onValueChange}
        options={[
          // Picking this goes back to the default.
          { value: '', label: fallback },
          ...(employees.data ?? []).map((e) => ({
            value: e.id,
            label: e.fullName,
            hint: e.jobTitle,
            keywords: e.code,
          })),
        ]}
        placeholder={fallback}
        searchPlaceholder={t('meal.searchEmployee')}
        emptyText={t('meal.noMatch')}
      />
      <p className="text-xs text-muted-foreground">{t('whoAteIt.hint')}</p>
    </div>
  );
}
