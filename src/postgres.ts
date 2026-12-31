import type {
  Batch,
  Issue,
  IssueState,
  SavedIssue,
  Storage,
  StoredReport,
  SymbolFormat,
} from "./storage.ts";

export type PostgresClient = {
  query: (
    text: string,
    values?: Array<unknown>,
  ) => Promise<{ rows: Array<unknown> }>;
};

const MIGRATIONS = [
  `
  create table nazarbead.issues (
    id bigint generated always as identity primary key,
    app text not null,
    fingerprint text not null,
    platform text not null,
    type text not null,
    message text not null,
    normalized_message text not null,
    culprit text,
    state text not null default 'open' check (state in ('open', 'resolved', 'ignored')),
    state_changed_at timestamptz,
    state_changed_by text,
    count bigint not null,
    first_at timestamptz not null,
    last_at timestamptz not null,
    first_version text not null,
    last_version text not null,
    spiked_at timestamptz,
    unique (app, fingerprint)
  );
  create index issues_last_at_idx on nazarbead.issues (last_at desc);
  create index issues_message_idx on nazarbead.issues (app, type, md5(normalized_message));
  create table nazarbead.examples (
    id bigint generated always as identity primary key,
    issue_id bigint not null references nazarbead.issues on delete cascade,
    at timestamptz not null,
    user_id text,
    report jsonb not null
  );
  create index examples_issue_idx on nazarbead.examples (issue_id, id desc);
  create index examples_user_idx on nazarbead.examples (user_id) where user_id is not null;
  create table nazarbead.hourly_counts (
    issue_id bigint not null references nazarbead.issues on delete cascade,
    hour timestamptz not null,
    count bigint not null,
    primary key (issue_id, hour)
  );
  create table nazarbead.daily_counts (
    issue_id bigint not null references nazarbead.issues on delete cascade,
    day date not null,
    count bigint not null,
    primary key (issue_id, day)
  );
  create table nazarbead.visitors (
    issue_id bigint not null references nazarbead.issues on delete cascade,
    visitor text not null,
    last_at timestamptz not null default now(),
    primary key (issue_id, visitor)
  );
  create table nazarbead.versions (
    app text not null,
    version text not null,
    first_at timestamptz not null default now(),
    primary key (app, version)
  );
  create table nazarbead.symbol_files (
    app text not null,
    version text not null,
    build text not null,
    format text not null,
    created_at timestamptz not null default now(),
    data bytea not null,
    primary key (app, build)
  );
  create table nazarbead.dropped (
    app text not null,
    day date not null default current_date,
    reason text not null,
    count bigint not null,
    primary key (app, day, reason)
  );
  `,
  `
  alter table nazarbead.symbol_files drop constraint symbol_files_pkey;
  alter table nazarbead.symbol_files add primary key (app, format, build);
  `,
];

const KEPT_SYMBOL_VERSIONS = 10;

const ISSUE_COLUMNS = `
  i.id::text, i.app, i.platform, i.type, i.message, i.culprit, i.state,
  i.state_changed_at as "stateChangedAt", i.state_changed_by as "stateChangedBy",
  i.count::float8 as count, i.first_at as "firstAt", i.last_at as "lastAt",
  i.first_version as "firstVersion", i.last_version as "lastVersion"`;

const SAVE = `
  with input as (
    select * from jsonb_to_recordset($1::jsonb) as x(
      app text, fingerprint text, platform text, type text, message text,
      "normalizedMessage" text, culprit text, version text, "isOutdated" boolean,
      count bigint, "firstAt" timestamptz, "lastAt" timestamptz, visitors jsonb, examples jsonb
    )
  ), placed as (
    select input.*, case when not "isOutdated" then input.fingerprint else coalesce(
      (select i.fingerprint from nazarbead.issues i
        where i.app = input.app and i.type = input.type
          and md5(i.normalized_message) = md5(input."normalizedMessage")
          and i.fingerprint <> 'outdated'
        order by i.last_at desc limit 1),
      'outdated') end as target
    from input
  ), totals as (
    select app, target, sum(count) as total, min("firstAt") as first_at, max("lastAt") as last_at
    from placed group by app, target
  ), latest as (
    select distinct on (app, target) * from placed order by app, target, "isOutdated", "lastAt" desc
  ), merged as (
    select latest.*, total, first_at, last_at from latest join totals using (app, target)
  ), known as (
    select i.app, i.fingerprint, i.state from nazarbead.issues i
    join merged on merged.app = i.app and merged.target = i.fingerprint
  ), seen as (
    insert into nazarbead.versions (app, version)
    select distinct app, version from input where not "isOutdated"
    on conflict do nothing
  ), saved as (
    insert into nazarbead.issues as i (
      app, fingerprint, platform, type, message, normalized_message, culprit,
      count, first_at, last_at, first_version, last_version
    )
    select app, target, platform,
      case when target = 'outdated' then 'OldVersion' else type end,
      case when target = 'outdated' then 'Errors from pages opened before the latest deploy' else message end,
      case when target = 'outdated' then '' else "normalizedMessage" end,
      case when target = 'outdated' then null else culprit end,
      total, first_at, last_at, version, version
    from merged
    order by app, target
    on conflict (app, fingerprint) do update set
      count = i.count + excluded.count,
      last_at = greatest(i.last_at, excluded.last_at),
      message = excluded.message,
      culprit = coalesce(excluded.culprit, i.culprit),
      last_version = excluded.last_version,
      state = case when i.state = 'resolved' and i.fingerprint <> 'outdated' and not exists (
        select 1 from nazarbead.versions v
        where v.app = i.app and v.version = excluded.last_version and v.first_at <= i.state_changed_at
      ) then 'open' else i.state end
    returning i.id, i.app, i.fingerprint, i.type, i.message, i.state
  ), linked as (
    select saved.id, placed.* from placed
    join saved on saved.app = placed.app and saved.fingerprint = placed.target
  ), hourly as (
    insert into nazarbead.hourly_counts as h (issue_id, hour, count)
    select id, date_trunc('hour', "lastAt"), sum(count) from linked group by 1, 2
    on conflict (issue_id, hour) do update set count = h.count + excluded.count
  ), daily as (
    insert into nazarbead.daily_counts as d (issue_id, day, count)
    select id, ("lastAt" at time zone 'UTC')::date, sum(count) from linked group by 1, 2
    on conflict (issue_id, day) do update set count = d.count + excluded.count
  ), people as (
    insert into nazarbead.visitors (issue_id, visitor)
    select distinct linked.id, visitor from linked, jsonb_array_elements_text(visitors) as visitor
    where (select count(*) from nazarbead.visitors v where v.issue_id = linked.id) < 1000
    on conflict (issue_id, visitor) do update set last_at = now()
  ), kept as (
    insert into nazarbead.examples (issue_id, at, user_id, report)
    select linked.id, (example->>'at')::timestamptz, example->>'user', example - 'user'
    from linked, jsonb_array_elements(examples) as example
  )
  select saved.id::text, saved.app, saved.type, saved.message,
    case
      when saved.fingerprint = 'outdated' then null
      when known.state is null then 'new'
      when known.state = 'resolved' and saved.state = 'open' then 'returned'
    end as change
  from saved left join known on known.app = saved.app and known.fingerprint = saved.fingerprint`;

const TODAY = "(now() at time zone 'UTC')::date";

const TRIM = `
  delete from nazarbead.examples where id in (
    select id from (
      select id, row_number() over (partition by issue_id order by id desc) as place
      from nazarbead.examples where issue_id = any($1::bigint[])
    ) as ranked where place > 50
  )`;

const MAINTAIN = [
  `delete from nazarbead.examples where at < now() - interval '90 days'
    or id in (select id from nazarbead.examples order by id desc offset 20000)`,
  `delete from nazarbead.hourly_counts where hour < now() - interval '14 days'`,
  `delete from nazarbead.daily_counts where day < ${TODAY} - 366`,
  `delete from nazarbead.visitors where last_at < now() - interval '90 days'`,
  `delete from nazarbead.dropped where day < ${TODAY} - 90`,
  `delete from nazarbead.versions where first_at < now() - interval '1 year'`,
  `delete from nazarbead.issues where last_at < now() - interval '1 year'`,
];

export type IssueFilter = {
  app?: string | null;
  state?: IssueState | null;
  search?: string | null;
  firstVersion?: string | null;
  since?: Date | null;
  before?: { lastAt: Date; id: string } | null;
  limit?: number;
};

export type ListedIssue = Issue & { people: number; days: Array<number> };

export type IssueExample = {
  id: string;
  at: Date;
  user: string | null;
  report: Omit<StoredReport, "user">;
};

export type IssueDetails = ListedIssue & {
  versions: Array<{ name: string; count: number }>;
  systems: Array<{ name: string; count: number }>;
  paths: Array<{ name: string; count: number }>;
  examples: Array<IssueExample>;
};

export type SymbolFile = {
  app: string;
  version: string;
  build: string;
  format: SymbolFormat;
  data: Uint8Array;
};

export type Spike = SavedIssue & { count: number };

export type PostgresStorage = Storage & {
  migrate: () => Promise<void>;
  list: (filter?: IssueFilter) => Promise<Array<ListedIssue>>;
  countByState: () => Promise<Record<IssueState, number>>;
  get: (id: string) => Promise<IssueDetails | null>;
  setState: (
    ids: Array<string>,
    state: IssueState,
    by: string,
  ) => Promise<Array<string>>;
  findSpikes: () => Promise<Array<Spike>>;
  getHealth: () => Promise<{
    lastAt: Date | null;
    dropped: Array<{ app: string; reason: string; count: number }>;
  }>;
  forgetUser: (user: string) => Promise<void>;
  /** Saves gzip-compressed symbol files and removes all but the app's latest 10 versions of the same format. */
  saveSymbols: (file: SymbolFile) => Promise<void>;
};

const DAYS = `array(
    select coalesce(d.count, 0)::float8 from generate_series(${TODAY} - 13, ${TODAY}, '1 day') as span(day)
    left join nazarbead.daily_counts d on d.issue_id = i.id and d.day = span.day::date order by span.day
  ) as days, (select count(*)::int from nazarbead.visitors v where v.issue_id = i.id) as people`;

export function createPostgresStorage(client: PostgresClient): PostgresStorage {
  async function rows<T>(
    text: string,
    values: Array<unknown> = [],
  ): Promise<Array<T>> {
    const result = await client.query(text, values);
    return result.rows as Array<T>;
  }

  async function countField(
    id: string,
    field: string,
  ): Promise<Array<{ name: string; count: number }>> {
    return rows<{ name: string; count: number }>(
      `select report->>$2 as name, count(*)::int as count from nazarbead.examples
        where issue_id = $1 and report ? $2 group by 1 order by 2 desc, 1 limit 10`,
      [id, field],
    );
  }

  return {
    async migrate() {
      const steps = MIGRATIONS.map(
        (sql, index) => `
          if not exists (select 1 from nazarbead.migrations where id = ${index + 1}) then
            ${sql}
            insert into nazarbead.migrations (id) values (${index + 1});
          end if;`,
      );
      await client.query(`do $migrate$ begin
        perform pg_advisory_xact_lock(hashtext('nazarbead'));
        create schema if not exists nazarbead;
        create table if not exists nazarbead.migrations (id int primary key, at timestamptz not null default now());
        ${steps.join("\n")}
      end $migrate$`);
    },
    async registerVersion(app, version) {
      await client.query(
        "insert into nazarbead.versions (app, version) values ($1, $2) on conflict do nothing",
        [app, version],
      );
    },
    async save({ issues, dropped }: Batch) {
      if (dropped.length > 0) {
        await client.query(
          `insert into nazarbead.dropped as d (day, app, reason, count)
            select ${TODAY}, app, reason, count from jsonb_to_recordset($1::jsonb) as x(app text, reason text, count bigint)
            on conflict (app, day, reason) do update set count = d.count + excluded.count`,
          [JSON.stringify(dropped)],
        );
      }

      if (issues.length === 0) {
        return [];
      }

      const saved = await rows<SavedIssue>(SAVE, [JSON.stringify(issues)]);
      await client.query(TRIM, [saved.map(({ id }) => id)]).catch(() => {});
      return saved;
    },
    async maintain() {
      for (const statement of MAINTAIN) {
        await client.query(statement);
      }
    },
    async list({
      app = null,
      state = null,
      search = null,
      firstVersion = null,
      since = null,
      before = null,
      limit = 50,
    } = {}) {
      return rows<ListedIssue>(
        `select ${ISSUE_COLUMNS}, ${DAYS} from nazarbead.issues i
          where ($1::text is null or i.app = $1) and ($2::text is null or i.state = $2)
            and ($3::text is null or strpos(lower(concat_ws(' ', i.type, i.message, i.culprit)), lower($3)) > 0)
            and ($4::timestamptz is null or (date_trunc('milliseconds', i.last_at), i.id) < ($4, $5::bigint))
            and ($7::text is null or starts_with(i.first_version, $7)) and ($8::timestamptz is null or i.last_at >= $8)
          order by date_trunc('milliseconds', i.last_at) desc, i.id desc limit $6`,
        [
          app,
          state,
          search,
          before?.lastAt ?? null,
          before?.id ?? null,
          limit,
          firstVersion,
          since,
        ],
      );
    },
    async countByState() {
      const counts = await rows<{ state: IssueState; count: number }>(
        "select state, count(*)::int as count from nazarbead.issues group by state",
      );
      const result = { open: 0, resolved: 0, ignored: 0 };
      for (const { state, count } of counts) {
        result[state] = count;
      }

      return result;
    },
    async get(id) {
      const [issue] = await rows<ListedIssue>(
        `select ${ISSUE_COLUMNS}, ${DAYS} from nazarbead.issues i where i.id = $1`,
        [id],
      );
      if (issue === undefined) {
        return null;
      }

      const [versions, systems, paths, examples] = await Promise.all([
        countField(id, "version"),
        countField(id, "system"),
        countField(id, "path"),
        rows<IssueExample>(
          `select id::text, at, user_id as user, report from nazarbead.examples
            where issue_id = $1 order by id desc limit 50`,
          [id],
        ),
      ]);
      return { ...issue, versions, systems, paths, examples };
    },
    async setState(ids, state, by) {
      const changed = await rows<{ id: string }>(
        `update nazarbead.issues set state = $2, state_changed_at = now(), state_changed_by = $3
          where id = any($1::bigint[]) and state <> $2 returning id::text`,
        [ids, state, by],
      );
      return changed.map(({ id }) => id);
    },
    async findSpikes() {
      return rows<Spike>(
        `with recent as (
          select issue_id,
            sum(count) filter (where hour >= date_trunc('hour', now())) as now_count,
            coalesce(sum(count) filter (where hour < date_trunc('hour', now())), 0) / 168.0 as usual
          from nazarbead.hourly_counts where hour >= date_trunc('hour', now()) - interval '7 days'
          group by issue_id
        )
        update nazarbead.issues i set spiked_at = now() from recent
        where recent.issue_id = i.id and i.state = 'open'
          and recent.now_count >= 20 and recent.now_count >= 10 * recent.usual
          and i.first_at < date_trunc('hour', now())
          and (i.spiked_at is null or i.spiked_at < now() - interval '1 day')
        returning i.id::text, i.app, i.type, i.message, null as change, recent.now_count::float8 as count`,
      );
    },
    async getHealth() {
      const [[latest], dropped] = await Promise.all([
        rows<{ lastAt: Date | null }>(
          'select max(last_at) as "lastAt" from nazarbead.issues',
        ),
        rows<{ app: string; reason: string; count: number }>(
          `select app, reason, sum(count)::float8 as count from nazarbead.dropped
            where day > ${TODAY} - 7 group by 1, 2 order by 3 desc`,
        ),
      ]);
      return { lastAt: latest?.lastAt ?? null, dropped };
    },
    async loadSymbols(app, format, build) {
      const [file] = await rows<{ data: Uint8Array }>(
        "select data from nazarbead.symbol_files where app = $1 and format = $2 and build = $3",
        [app, format, build],
      );
      return file?.data ?? null;
    },
    async saveSymbols({ app, version, build, format, data }) {
      await client.query(
        `insert into nazarbead.symbol_files (app, version, build, format, data) values ($1, $2, $3, $4, $5)
          on conflict (app, format, build) do update
          set version = excluded.version, data = excluded.data, created_at = now()`,
        [app, version, build, format, data],
      );
      await client.query(
        `delete from nazarbead.symbol_files where app = $1 and format = $2 and version not in (
          select version from nazarbead.symbol_files where app = $1 and format = $2
          group by version order by max(created_at) desc limit ${KEPT_SYMBOL_VERSIONS}
        )`,
        [app, format],
      );
    },
    async forgetUser(user) {
      await client.query(
        "update nazarbead.examples set user_id = null where user_id = $1",
        [user],
      );
    },
  };
}
