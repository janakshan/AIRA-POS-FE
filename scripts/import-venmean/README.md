# Venmean import

Imports the old Venmean (VB.NET) POS database into RBP through the API: categories and
subcategories, products (enabled at one location, with kitchen station and quick-pad order),
tables, employees (PINs) and login users.

Input is the SQL Server script from the old system's backup (`backup/3011/vm.sql`, UTF-16).

```bash
pnpm import:venmean --sql "<path>/vm.sql" --api https://aira-pos-fe.janaksan-jana.workers.dev \
  --email owner@pilot.demo --password '…' --user-password '…' [--location loc_MAIN] \
  [--only categories,products,tables,employees,users] [--dry-run]
```

`--api`, `--email`, `--password`, `--user-password` can also come from `IMPORT_API_URL`,
`IMPORT_EMAIL`, `IMPORT_PASSWORD`, `IMPORT_USER_PASSWORD`. Start with `--dry-run`.

**Re-runnable.** Rows are matched by a stable key and updated, never duplicated:

| Old table      | New record         | Matched by                 |
| -------------- | ------------------ | -------------------------- |
| tblCategory    | category           | code `VM-C<CategoryID>`    |
| tblSubCategory | child category     | code `VM-S<SubCategoryID>` |
| tblItem        | product + location | code `VM-<ItemID>`         |
| tblTable       | table              | name at the location       |
| tblStaff       | employee           | full name                  |
| tblLogin       | user               | `<username>@penizula.demo` |

Names, prices, categories, quick-pad flag and barcodes are kept in sync on every run. PINs and
passwords are only set when the employee/user is first created.

**Mapping rules** (spelling fixes, colours, kitchen stations, staff PINs and roles) are in
`config.mjs`. The old passwords and PINs are encrypted, so new ones are set there.

**Known gap:** the backend grants an employee's PIN permissions through a linked login user
(`TenantUser.employeeId`), and no API sets that link. Imported PINs identify the employee but
are refused for actions (`EMPLOYEE_NOT_AUTHORIZED`) until the backend links them.
