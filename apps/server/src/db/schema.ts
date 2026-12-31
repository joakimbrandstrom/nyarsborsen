export const migrations = [
  {
    version: 1,
    sql: `
      CREATE TABLE parties (
        id TEXT PRIMARY KEY,
        join_code TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80),
        state TEXT NOT NULL DEFAULT 'lobby'
          CHECK (state IN ('lobby', 'open', 'halted', 'closed', 'archived')),
        roster_locked INTEGER NOT NULL DEFAULT 0 CHECK (roster_locked IN (0, 1)),
        rules_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(rules_json) AND json_type(rules_json) = 'object'),
        revision INTEGER NOT NULL DEFAULT 0 CHECK (revision BETWEEN 0 AND 9007199254740991),
        created_at TEXT NOT NULL,
        closed_at TEXT,
        CHECK ((state IN ('closed', 'archived')) = (closed_at IS NOT NULL))
      ) STRICT;

      CREATE TRIGGER parties_lifecycle BEFORE UPDATE OF state ON parties
      WHEN NOT (
        OLD.state = NEW.state
        OR (OLD.state = 'lobby' AND NEW.state = 'open')
        OR (OLD.state = 'open' AND NEW.state IN ('halted', 'closed'))
        OR (OLD.state = 'halted' AND NEW.state IN ('open', 'closed'))
        OR (OLD.state = 'closed' AND NEW.state = 'archived')
      )
      BEGIN
        SELECT RAISE(ABORT, 'illegal party state transition');
      END;

      CREATE TABLE participants (
        party_id TEXT NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
        id TEXT NOT NULL,
        name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 50),
        name_key TEXT NOT NULL CHECK (length(name_key) > 0),
        joined_at TEXT NOT NULL,
        PRIMARY KEY (party_id, id),
        UNIQUE (party_id, name_key)
      ) STRICT;

      CREATE TABLE companies (
        party_id TEXT NOT NULL,
        id TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 60),
        name_key TEXT NOT NULL CHECK (length(name_key) > 0),
        initial_quote INTEGER NOT NULL CHECK (initial_quote BETWEEN 1 AND 9007199254740991),
        quote INTEGER NOT NULL CHECK (quote BETWEEN 1 AND 9007199254740991),
        quote_revision INTEGER NOT NULL DEFAULT 0 CHECK (quote_revision BETWEEN 0 AND 9007199254740991),
        PRIMARY KEY (party_id, id),
        UNIQUE (party_id, name_key),
        UNIQUE (party_id, owner_id),
        FOREIGN KEY (party_id, owner_id) REFERENCES participants(party_id, id) ON DELETE CASCADE
      ) STRICT;

      CREATE TABLE sessions (
        token_hash TEXT PRIMARY KEY,
        party_id TEXT NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK (role IN ('host', 'player', 'tv')),
        participant_id TEXT,
        created_at TEXT NOT NULL,
        CHECK ((role = 'player') = (participant_id IS NOT NULL)),
        FOREIGN KEY (party_id, participant_id) REFERENCES participants(party_id, id) ON DELETE CASCADE
      ) STRICT;
      CREATE INDEX sessions_party ON sessions(party_id, participant_id);

      CREATE TABLE trades (
        party_id TEXT NOT NULL,
        id TEXT NOT NULL,
        participant_id TEXT NOT NULL,
        company_id TEXT NOT NULL,
        side TEXT NOT NULL CHECK (side IN ('buy', 'sell')),
        quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 9007199254740991),
        quote INTEGER NOT NULL CHECK (quote BETWEEN 1 AND 9007199254740991),
        quote_revision INTEGER NOT NULL CHECK (quote_revision BETWEEN 0 AND 9007199254740991),
        idempotency_key TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (party_id, id),
        UNIQUE (party_id, participant_id, idempotency_key),
        UNIQUE (party_id, participant_id, id),
        FOREIGN KEY (party_id, participant_id) REFERENCES participants(party_id, id) ON DELETE CASCADE,
        FOREIGN KEY (party_id, company_id) REFERENCES companies(party_id, id) ON DELETE CASCADE,
        CHECK (quantity * quote <= 9007199254740991)
      ) STRICT;
      CREATE INDEX trades_company ON trades(party_id, company_id);

      CREATE TABLE cash_entries (
        party_id TEXT NOT NULL,
        participant_id TEXT NOT NULL,
        id TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('starting_cash', 'trade')),
        delta INTEGER NOT NULL CHECK (delta BETWEEN -9007199254740991 AND 9007199254740991),
        trade_id TEXT,
        created_at TEXT NOT NULL,
        PRIMARY KEY (party_id, id),
        UNIQUE (party_id, trade_id),
        FOREIGN KEY (party_id, participant_id) REFERENCES participants(party_id, id) ON DELETE CASCADE,
        FOREIGN KEY (party_id, participant_id, trade_id)
          REFERENCES trades(party_id, participant_id, id) ON DELETE CASCADE,
        CHECK ((kind = 'trade' AND trade_id IS NOT NULL AND delta != 0)
          OR (kind = 'starting_cash' AND trade_id IS NULL AND delta >= 0))
      ) STRICT;
      CREATE INDEX cash_entries_participant ON cash_entries(party_id, participant_id);
      CREATE UNIQUE INDEX cash_starting_once ON cash_entries(party_id, participant_id)
        WHERE kind = 'starting_cash';

      CREATE TABLE holdings (
        party_id TEXT NOT NULL,
        participant_id TEXT NOT NULL,
        company_id TEXT NOT NULL,
        quantity INTEGER NOT NULL CHECK (quantity BETWEEN 0 AND 9007199254740991),
        PRIMARY KEY (party_id, participant_id, company_id),
        FOREIGN KEY (party_id, participant_id) REFERENCES participants(party_id, id) ON DELETE CASCADE,
        FOREIGN KEY (party_id, company_id) REFERENCES companies(party_id, id) ON DELETE CASCADE
      ) STRICT;
      CREATE INDEX holdings_company ON holdings(party_id, company_id);

      CREATE TABLE games (
        party_id TEXT NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
        id TEXT NOT NULL,
        name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
        state TEXT NOT NULL DEFAULT 'announced' CHECK (state IN ('announced', 'settled', 'cancelled')),
        created_at TEXT NOT NULL,
        settled_at TEXT,
        PRIMARY KEY (party_id, id),
        CHECK ((state = 'settled') = (settled_at IS NOT NULL))
      ) STRICT;

      CREATE TABLE game_results (
        party_id TEXT NOT NULL,
        game_id TEXT NOT NULL,
        company_id TEXT NOT NULL,
        outcome TEXT NOT NULL CHECK (outcome IN ('first', 'second', 'last', 'personal_record', 'duel', 'custom')),
        PRIMARY KEY (party_id, game_id, company_id),
        FOREIGN KEY (party_id, game_id) REFERENCES games(party_id, id) ON DELETE CASCADE,
        FOREIGN KEY (party_id, company_id) REFERENCES companies(party_id, id) ON DELETE CASCADE
      ) STRICT;
      CREATE INDEX game_results_company ON game_results(party_id, company_id);

      CREATE TABLE missions (
        party_id TEXT NOT NULL,
        id TEXT NOT NULL,
        participant_id TEXT NOT NULL,
        template_id TEXT NOT NULL,
        content TEXT NOT NULL CHECK (length(trim(content)) BETWEEN 1 AND 500),
        state TEXT NOT NULL DEFAULT 'assigned'
          CHECK (state IN ('assigned', 'claimed', 'approved', 'rejected', 'exposed', 'declined', 'swapped')),
        revealed INTEGER NOT NULL DEFAULT 0 CHECK (revealed IN (0, 1)),
        assigned_at TEXT NOT NULL,
        claimed_at TEXT,
        reviewed_at TEXT,
        PRIMARY KEY (party_id, id),
        FOREIGN KEY (party_id, participant_id) REFERENCES participants(party_id, id) ON DELETE CASCADE,
        CHECK ((state IN ('claimed', 'approved', 'rejected')) = (claimed_at IS NOT NULL)
          OR (state = 'exposed')),
        CHECK ((state IN ('approved', 'rejected', 'exposed')) = (reviewed_at IS NOT NULL))
      ) STRICT;
      CREATE INDEX missions_participant ON missions(party_id, participant_id);
      CREATE UNIQUE INDEX missions_one_active ON missions(party_id, participant_id)
        WHERE state IN ('assigned', 'claimed');

      CREATE TABLE market_events (
        party_id TEXT NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
        id TEXT NOT NULL,
        revision INTEGER NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991),
        kind TEXT NOT NULL CHECK (kind IN ('status', 'game', 'mission', 'correction')),
        reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 240),
        idempotency_key TEXT,
        game_id TEXT,
        mission_id TEXT,
        created_at TEXT NOT NULL,
        PRIMARY KEY (party_id, id),
        UNIQUE (party_id, revision),
        UNIQUE (party_id, id, revision),
        UNIQUE (party_id, idempotency_key),
        UNIQUE (party_id, mission_id),
        FOREIGN KEY (party_id, game_id) REFERENCES games(party_id, id) ON DELETE CASCADE,
        FOREIGN KEY (party_id, mission_id) REFERENCES missions(party_id, id) ON DELETE CASCADE
      ) STRICT;
      CREATE INDEX market_events_game ON market_events(party_id, game_id);

      CREATE TABLE price_points (
        party_id TEXT NOT NULL,
        company_id TEXT NOT NULL,
        revision INTEGER NOT NULL CHECK (revision BETWEEN 0 AND 9007199254740991),
        event_id TEXT,
        before_quote INTEGER CHECK (before_quote BETWEEN 1 AND 9007199254740991),
        quote INTEGER NOT NULL CHECK (quote BETWEEN 1 AND 9007199254740991),
        created_at TEXT NOT NULL,
        PRIMARY KEY (party_id, company_id, revision),
        UNIQUE (party_id, company_id, event_id),
        FOREIGN KEY (party_id, company_id) REFERENCES companies(party_id, id) ON DELETE CASCADE,
        FOREIGN KEY (party_id, event_id, revision)
          REFERENCES market_events(party_id, id, revision) ON DELETE CASCADE,
        CHECK ((revision = 0 AND event_id IS NULL AND before_quote IS NULL)
          OR (revision > 0 AND event_id IS NOT NULL AND before_quote IS NOT NULL))
      ) STRICT;
      CREATE INDEX price_points_event ON price_points(party_id, event_id);
    `,
  },
  {
    version: 2,
    sql: `
      ALTER TABLE market_events ADD COLUMN request_json TEXT
        CHECK (request_json IS NULL OR json_valid(request_json));

      CREATE TRIGGER parties_rules_locked BEFORE UPDATE OF rules_json ON parties
      WHEN OLD.state != 'lobby' AND OLD.rules_json != NEW.rules_json
      BEGIN
        SELECT RAISE(ABORT, 'market rules are locked');
      END;

      CREATE TRIGGER market_events_immutable BEFORE UPDATE ON market_events
      BEGIN
        SELECT RAISE(ABORT, 'market events are immutable');
      END;

      CREATE TRIGGER prices_immutable BEFORE UPDATE ON price_points
      WHEN OLD.revision > 0
      BEGIN
        SELECT RAISE(ABORT, 'committed prices are immutable');
      END;

      CREATE TRIGGER market_events_preserved BEFORE DELETE ON market_events
      WHEN EXISTS (SELECT 1 FROM parties WHERE id = OLD.party_id)
      BEGIN
        SELECT RAISE(ABORT, 'market events are immutable');
      END;

      CREATE TRIGGER prices_preserved BEFORE DELETE ON price_points
      WHEN OLD.revision > 0 AND EXISTS (SELECT 1 FROM parties WHERE id = OLD.party_id)
      BEGIN
        SELECT RAISE(ABORT, 'committed prices are immutable');
      END;
    `,
  },
  {
    version: 3,
    sql: "ALTER TABLE parties ADD COLUMN public_base_url TEXT",
  },
  {
    version: 4,
    sql: `
      ALTER TABLE trades ADD COLUMN cash_after INTEGER
        CHECK (cash_after BETWEEN 0 AND 9007199254740991);
      ALTER TABLE trades ADD COLUMN holding_after INTEGER
        CHECK (holding_after BETWEEN 0 AND 9007199254740991);
    `,
  },
  {
    version: 5,
    sql: `
      ALTER TABLE games ADD COLUMN creation_key TEXT
        CHECK (creation_key IS NULL OR length(creation_key) BETWEEN 1 AND 128);
      CREATE UNIQUE INDEX games_creation_key ON games(party_id, creation_key)
        WHERE creation_key IS NOT NULL;
      CREATE UNIQUE INDEX market_events_game_settlement ON market_events(party_id, game_id)
        WHERE kind = 'game' AND game_id IS NOT NULL;
    `,
  },
  {
    version: 6,
    sql: `
      CREATE TABLE final_market_results (
        party_id TEXT PRIMARY KEY REFERENCES parties(id) ON DELETE CASCADE,
        idempotency_key TEXT NOT NULL,
        results_json TEXT NOT NULL CHECK (json_valid(results_json) AND json_type(results_json) = 'object')
      ) STRICT;

      CREATE TRIGGER final_market_results_immutable BEFORE UPDATE ON final_market_results
      BEGIN
        SELECT RAISE(ABORT, 'final market results are immutable');
      END;

      CREATE TRIGGER final_market_results_preserved BEFORE DELETE ON final_market_results
      WHEN EXISTS (SELECT 1 FROM parties WHERE id = OLD.party_id)
      BEGIN
        SELECT RAISE(ABORT, 'final market results are immutable');
      END;
    `,
  },
  {
    version: 7,
    sql: `
            CREATE TABLE optional_events (
        party_id TEXT NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
        id TEXT NOT NULL,
        type TEXT NOT NULL
          CHECK (type IN ('insider', 'press_conference', 'duel', 'alliance')),
        state TEXT NOT NULL DEFAULT 'active'
          CHECK (state IN ('active', 'settled', 'cancelled', 'skipped')),
        title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 140),
        participant_id TEXT,
        category TEXT,
        company_id TEXT,
        company_ids_json TEXT NOT NULL DEFAULT '[]'
          CHECK (json_valid(company_ids_json) AND json_type(company_ids_json) = 'array'),
        started_at TEXT NOT NULL,
        ends_at TEXT,
        duration_seconds INTEGER,
        created_at TEXT NOT NULL,
        created_revision INTEGER NOT NULL
          CHECK (created_revision BETWEEN 1 AND 9007199254740991),
        launch_reason TEXT NOT NULL CHECK (length(trim(launch_reason)) BETWEEN 1 AND 240),
        launch_key TEXT NOT NULL CHECK (length(launch_key) BETWEEN 1 AND 128),
        launch_request_json TEXT NOT NULL
          CHECK (json_valid(launch_request_json) AND json_type(launch_request_json) = 'object'),
        finalized_at TEXT,
        finalized_revision INTEGER
          CHECK (finalized_revision IS NULL OR finalized_revision BETWEEN 1 AND 9007199254740991),
        finalize_action TEXT
          CHECK (finalize_action IS NULL OR finalize_action IN ('settled', 'cancelled', 'skipped')),
        finalize_reason TEXT
          CHECK (finalize_reason IS NULL OR length(trim(finalize_reason)) BETWEEN 1 AND 240),
        finalize_key TEXT CHECK (finalize_key IS NULL OR length(finalize_key) BETWEEN 1 AND 128),
        finalize_request_json TEXT
          CHECK (finalize_request_json IS NULL OR (json_valid(finalize_request_json) AND json_type(finalize_request_json) = 'object')),
        result_json TEXT
          CHECK (result_json IS NULL OR (json_valid(result_json) AND json_type(result_json) = 'object')),
        settlement_event_id TEXT,
        PRIMARY KEY (party_id, id),
        UNIQUE (party_id, launch_key),
        UNIQUE (party_id, finalize_key),
        FOREIGN KEY (party_id, participant_id) REFERENCES participants(party_id, id) ON DELETE CASCADE,
        FOREIGN KEY (party_id, company_id) REFERENCES companies(party_id, id) ON DELETE CASCADE,
        CHECK ((state = 'active') = (finalized_at IS NULL)),
        CHECK ((state = 'active') = (finalized_revision IS NULL)),
        CHECK ((state = 'active') = (finalize_action IS NULL)),
        CHECK ((state = 'active') = (finalize_reason IS NULL)),
        CHECK ((state = 'active') = (finalize_key IS NULL)),
        CHECK ((state = 'active') = (finalize_request_json IS NULL)),
        CHECK ((state = 'settled') = (result_json IS NOT NULL)),
        CHECK ((type = 'insider') = (participant_id IS NOT NULL AND category IS NOT NULL AND company_id IS NOT NULL)),
        CHECK ((type = 'press_conference') = (company_id IS NOT NULL AND ends_at IS NOT NULL AND duration_seconds = 30)),
        CHECK ((type IN ('insider', 'press_conference')) = (company_ids_json = '[]')),
        CHECK ((type IN ('duel', 'alliance')) = (json_array_length(company_ids_json) BETWEEN 2 AND 20)),
        CHECK ((type IN ('duel', 'alliance')) = (participant_id IS NULL AND company_id IS NULL)),
        CHECK (type != 'press_conference' OR participant_id IS NULL),
        CHECK (type = 'insider' OR category IS NULL)
      ) STRICT;

      CREATE INDEX optional_events_party ON optional_events(party_id, created_at, id);

      CREATE TRIGGER optional_events_lifecycle BEFORE UPDATE ON optional_events
      WHEN OLD.state != 'active' OR NEW.state = 'active'
      BEGIN
        SELECT RAISE(ABORT, 'illegal optional event transition');
      END;

      CREATE TRIGGER optional_events_preserved BEFORE DELETE ON optional_events
      WHEN EXISTS (SELECT 1 FROM parties WHERE id = OLD.party_id)
      BEGIN
        SELECT RAISE(ABORT, 'optional events are immutable');
      END;

      CREATE TABLE market_events_v7 (
        party_id TEXT NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
        id TEXT NOT NULL,
        revision INTEGER NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991),
        kind TEXT NOT NULL CHECK (kind IN ('status', 'game', 'mission', 'correction', 'optional')),
        reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 240),
        idempotency_key TEXT,
        game_id TEXT,
        mission_id TEXT,
        optional_event_id TEXT,
        created_at TEXT NOT NULL,
        request_json TEXT CHECK (request_json IS NULL OR json_valid(request_json)),
        PRIMARY KEY (party_id, id),
        UNIQUE (party_id, revision),
        UNIQUE (party_id, id, revision),
        UNIQUE (party_id, idempotency_key),
        UNIQUE (party_id, mission_id),
        FOREIGN KEY (party_id, game_id) REFERENCES games(party_id, id) ON DELETE CASCADE,
        FOREIGN KEY (party_id, mission_id) REFERENCES missions(party_id, id) ON DELETE CASCADE,
        FOREIGN KEY (party_id, optional_event_id) REFERENCES optional_events(party_id, id) ON DELETE CASCADE
      ) STRICT;

      INSERT INTO market_events_v7 (
        party_id, id, revision, kind, reason, idempotency_key,
        game_id, mission_id, created_at, request_json
      )
      SELECT party_id, id, revision, kind, reason, idempotency_key,
        game_id, mission_id, created_at, request_json
      FROM market_events;

      DROP TABLE market_events;
      ALTER TABLE market_events_v7 RENAME TO market_events;

      CREATE INDEX market_events_game ON market_events(party_id, game_id);
      CREATE UNIQUE INDEX market_events_game_settlement ON market_events(party_id, game_id)
        WHERE kind = 'game' AND game_id IS NOT NULL;
      CREATE INDEX market_events_optional ON market_events(party_id, optional_event_id);

      CREATE TRIGGER market_events_immutable BEFORE UPDATE ON market_events
      BEGIN
        SELECT RAISE(ABORT, 'market events are immutable');
      END;

      CREATE TRIGGER market_events_preserved BEFORE DELETE ON market_events
      WHEN EXISTS (SELECT 1 FROM parties WHERE id = OLD.party_id)
      BEGIN
        SELECT RAISE(ABORT, 'market events are immutable');
      END;
    `,
  },
  {
    version: 8,
    sql: `
            CREATE TABLE dividends (
        party_id TEXT NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
        id TEXT NOT NULL,
        company_id TEXT NOT NULL,
        amount_per_share INTEGER NOT NULL
          CHECK (amount_per_share BETWEEN 1 AND 9007199254740991),
        state TEXT NOT NULL DEFAULT 'announced'
          CHECK (state IN ('announced', 'settled')),
        idempotency_key TEXT NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 128),
        reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 240),
        revision INTEGER NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991),
        settled_revision INTEGER
          CHECK (settled_revision BETWEEN 1 AND 9007199254740991),
        settled_idempotency_key TEXT
          CHECK (settled_idempotency_key IS NULL OR length(settled_idempotency_key) BETWEEN 1 AND 128),
        created_at TEXT NOT NULL,
        settled_at TEXT,
        PRIMARY KEY (party_id, id),
        UNIQUE (party_id, idempotency_key),
        UNIQUE (party_id, revision),
        UNIQUE (party_id, settled_revision),
        FOREIGN KEY (party_id, company_id)
          REFERENCES companies(party_id, id) ON DELETE CASCADE,
        CHECK ((state = 'settled') = (
          settled_at IS NOT NULL
          AND settled_revision IS NOT NULL
          AND settled_idempotency_key IS NOT NULL
        ))
      ) STRICT;

      CREATE TRIGGER dividends_only_settle BEFORE UPDATE ON dividends
      WHEN OLD.state = 'settled'
        OR OLD.company_id != NEW.company_id
        OR OLD.amount_per_share != NEW.amount_per_share
        OR OLD.idempotency_key != NEW.idempotency_key
        OR OLD.reason != NEW.reason
        OR OLD.revision != NEW.revision
        OR OLD.created_at != NEW.created_at
        OR NEW.state != 'settled'
      BEGIN
        SELECT RAISE(ABORT, 'settled dividends are immutable');
      END;

      CREATE TRIGGER dividends_preserved BEFORE DELETE ON dividends
      WHEN EXISTS (SELECT 1 FROM parties WHERE id = OLD.party_id)
      BEGIN
        SELECT RAISE(ABORT, 'dividends are preserved');
      END;

      CREATE TABLE dividend_holdings (
        party_id TEXT NOT NULL,
        dividend_id TEXT NOT NULL,
        participant_id TEXT NOT NULL,
        quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 9007199254740991),
        amount INTEGER NOT NULL CHECK (amount BETWEEN 1 AND 9007199254740991),
        PRIMARY KEY (party_id, dividend_id, participant_id),
        FOREIGN KEY (party_id, dividend_id)
          REFERENCES dividends(party_id, id) ON DELETE CASCADE,
        FOREIGN KEY (party_id, participant_id)
          REFERENCES participants(party_id, id) ON DELETE CASCADE
      ) STRICT;

      CREATE TRIGGER dividend_holdings_immutable BEFORE UPDATE ON dividend_holdings
      BEGIN
        SELECT RAISE(ABORT, 'dividend record snapshots are immutable');
      END;

      CREATE TRIGGER dividend_holdings_preserved BEFORE DELETE ON dividend_holdings
      WHEN EXISTS (SELECT 1 FROM parties WHERE id = OLD.party_id)
      BEGIN
        SELECT RAISE(ABORT, 'dividend record snapshots are immutable');
      END;

      CREATE TABLE cash_entries_v8 (
        party_id TEXT NOT NULL,
        participant_id TEXT NOT NULL,
        id TEXT NOT NULL,
        kind TEXT NOT NULL
          CHECK (kind IN ('starting_cash', 'trade', 'dividend')),
        delta INTEGER NOT NULL
          CHECK (delta BETWEEN -9007199254740991 AND 9007199254740991),
        trade_id TEXT,
        dividend_id TEXT,
        created_at TEXT NOT NULL,
        PRIMARY KEY (party_id, id),
        UNIQUE (party_id, trade_id),
        FOREIGN KEY (party_id, participant_id)
          REFERENCES participants(party_id, id) ON DELETE CASCADE,
        FOREIGN KEY (party_id, participant_id, trade_id)
          REFERENCES trades(party_id, participant_id, id) ON DELETE CASCADE,
        FOREIGN KEY (party_id, dividend_id)
          REFERENCES dividends(party_id, id) ON DELETE CASCADE,
        CHECK (
          (kind = 'trade' AND trade_id IS NOT NULL AND dividend_id IS NULL AND delta != 0)
          OR (kind = 'starting_cash' AND trade_id IS NULL AND dividend_id IS NULL AND delta >= 0)
          OR (kind = 'dividend' AND trade_id IS NULL AND dividend_id IS NOT NULL AND delta > 0)
        )
      ) STRICT;

      INSERT INTO cash_entries_v8 (
        party_id, participant_id, id, kind, delta, trade_id, dividend_id, created_at
      )
      SELECT party_id, participant_id, id, kind, delta, trade_id, NULL, created_at
      FROM cash_entries;

      DROP TABLE cash_entries;
      ALTER TABLE cash_entries_v8 RENAME TO cash_entries;

      CREATE INDEX cash_entries_participant ON cash_entries(party_id, participant_id);
      CREATE UNIQUE INDEX cash_starting_once ON cash_entries(party_id, participant_id)
        WHERE kind = 'starting_cash';
      CREATE UNIQUE INDEX cash_dividend_once
        ON cash_entries(party_id, participant_id, dividend_id)
        WHERE kind = 'dividend';
    `,
  },
  {
    version: 9,
    sql: `
      CREATE TABLE mission_pack_versions (
        pack_id TEXT NOT NULL CHECK (length(pack_id) BETWEEN 1 AND 40),
        version INTEGER NOT NULL CHECK (version BETWEEN 1 AND 1000000),
        name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80),
        missions_json TEXT NOT NULL
          CHECK (json_valid(missions_json) AND json_type(missions_json) = 'array'),
        created_at TEXT NOT NULL,
        PRIMARY KEY (pack_id, version)
      ) STRICT;

      CREATE TRIGGER mission_pack_versions_immutable BEFORE UPDATE ON mission_pack_versions
      BEGIN
        SELECT RAISE(ABORT, 'mission pack versions are immutable');
      END;

      CREATE TRIGGER mission_pack_versions_preserved BEFORE DELETE ON mission_pack_versions
      BEGIN
        SELECT RAISE(ABORT, 'mission pack versions are immutable');
      END;

      CREATE TABLE party_template_versions (
        template_id TEXT NOT NULL CHECK (length(template_id) BETWEEN 1 AND 40),
        version INTEGER NOT NULL CHECK (version BETWEEN 1 AND 1000000),
        name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80),
        description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 240),
        rules_json TEXT NOT NULL
          CHECK (json_valid(rules_json) AND json_type(rules_json) = 'object'),
        settings_json TEXT NOT NULL
          CHECK (json_valid(settings_json) AND json_type(settings_json) = 'object'),
        mission_packs_json TEXT NOT NULL
          CHECK (json_valid(mission_packs_json) AND json_type(mission_packs_json) = 'array'),
        created_at TEXT NOT NULL,
        PRIMARY KEY (template_id, version)
      ) STRICT;

      CREATE TRIGGER party_template_versions_immutable BEFORE UPDATE ON party_template_versions
      BEGIN
        SELECT RAISE(ABORT, 'template versions are immutable');
      END;

      CREATE TRIGGER party_template_versions_preserved BEFORE DELETE ON party_template_versions
      BEGIN
        SELECT RAISE(ABORT, 'template versions are immutable');
      END;

      ALTER TABLE parties ADD COLUMN settings_json TEXT NOT NULL DEFAULT '{}'
        CHECK (json_valid(settings_json) AND json_type(settings_json) = 'object');
      ALTER TABLE parties ADD COLUMN template_id TEXT
        CHECK (template_id IS NULL OR length(template_id) BETWEEN 1 AND 40);
      ALTER TABLE parties ADD COLUMN template_version INTEGER
        CHECK (template_version IS NULL OR template_version BETWEEN 1 AND 1000000);

      CREATE TRIGGER parties_template_pair_insert BEFORE INSERT ON parties
      WHEN (NEW.template_id IS NULL) != (NEW.template_version IS NULL)
      BEGIN
        SELECT RAISE(ABORT, 'template reference must include id and version');
      END;

      CREATE TRIGGER parties_template_pair_update BEFORE UPDATE OF template_id, template_version ON parties
      WHEN (NEW.template_id IS NULL) != (NEW.template_version IS NULL)
      BEGIN
        SELECT RAISE(ABORT, 'template reference must include id and version');
      END;

      CREATE TRIGGER parties_settings_locked BEFORE UPDATE OF settings_json, template_id, template_version ON parties
      WHEN OLD.state != 'lobby' AND (
        OLD.settings_json != NEW.settings_json
        OR OLD.template_id IS NOT NEW.template_id
        OR OLD.template_version IS NOT NEW.template_version
      )
      BEGIN
        SELECT RAISE(ABORT, 'party settings are locked');
      END;
    `,
  },
  {
    version: 10,
    sql: `
      CREATE TABLE shareholder_meetings (
        party_id TEXT NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
        id TEXT NOT NULL,
        company_id TEXT NOT NULL,
        challenge_template_id TEXT NOT NULL
          CHECK (challenge_template_id IN ('allsang', 'fragasport', 'sallskapsspel', 'nyarslofte')),
        title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 140),
        description TEXT NOT NULL CHECK (length(trim(description)) BETWEEN 1 AND 500),
        state TEXT NOT NULL DEFAULT 'open'
          CHECK (state IN ('open', 'closed', 'cancelled', 'declined')),
        revision INTEGER NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991),
        launch_key TEXT NOT NULL CHECK (length(launch_key) BETWEEN 1 AND 128),
        launch_request_json TEXT NOT NULL
          CHECK (json_valid(launch_request_json) AND json_type(launch_request_json) = 'object'),
        launch_reason TEXT NOT NULL CHECK (length(trim(launch_reason)) BETWEEN 1 AND 240),
        created_at TEXT NOT NULL,
        finalized_at TEXT,
        finalized_revision INTEGER
          CHECK (finalized_revision IS NULL OR finalized_revision BETWEEN 1 AND 9007199254740991),
        finalize_action TEXT
          CHECK (finalize_action IS NULL OR finalize_action IN ('closed', 'cancelled', 'declined')),
        finalize_key TEXT
          CHECK (finalize_key IS NULL OR length(finalize_key) BETWEEN 1 AND 128),
        finalize_request_json TEXT
          CHECK (finalize_request_json IS NULL OR (
            json_valid(finalize_request_json) AND json_type(finalize_request_json) = 'object'
          )),
        finalize_reason TEXT
          CHECK (finalize_reason IS NULL OR length(trim(finalize_reason)) BETWEEN 1 AND 240),
        result_json TEXT
          CHECK (result_json IS NULL OR (
            json_valid(result_json) AND json_type(result_json) = 'object'
          )),
        outcome_note TEXT
          CHECK (outcome_note IS NULL OR length(trim(outcome_note)) BETWEEN 1 AND 240),
        outcome_revision INTEGER
          CHECK (outcome_revision IS NULL OR outcome_revision BETWEEN 1 AND 9007199254740991),
        outcome_key TEXT
          CHECK (outcome_key IS NULL OR length(outcome_key) BETWEEN 1 AND 128),
        outcome_recorded_at TEXT,
        PRIMARY KEY (party_id, id),
        UNIQUE (party_id, launch_key),
        UNIQUE (party_id, revision),
        UNIQUE (party_id, finalized_revision),
        UNIQUE (party_id, finalize_key),
        UNIQUE (party_id, outcome_key),
        UNIQUE (party_id, outcome_revision),
        FOREIGN KEY (party_id, company_id)
          REFERENCES companies(party_id, id) ON DELETE CASCADE,
        CHECK ((state = 'open') = (finalized_at IS NULL)),
        CHECK ((state = 'open') = (finalized_revision IS NULL)),
        CHECK ((state = 'open') = (finalize_action IS NULL)),
        CHECK ((state = 'open') = (finalize_key IS NULL)),
        CHECK ((state = 'open') = (finalize_request_json IS NULL)),
        CHECK ((state = 'open') = (finalize_reason IS NULL)),
        CHECK (state != 'closed' OR result_json IS NOT NULL),
        CHECK (state = 'closed' OR result_json IS NULL),
        CHECK ((outcome_note IS NULL) = (outcome_revision IS NULL)),
        CHECK ((outcome_note IS NULL) = (outcome_key IS NULL)),
        CHECK ((outcome_note IS NULL) = (outcome_recorded_at IS NULL)),
        CHECK (outcome_note IS NULL OR state = 'closed')
      ) STRICT;

      CREATE INDEX shareholder_meetings_party
        ON shareholder_meetings(party_id, revision, id);

      CREATE TRIGGER shareholder_meetings_lifecycle BEFORE UPDATE ON shareholder_meetings
      WHEN NOT (
        (OLD.state = 'open' AND NEW.state IN ('closed', 'cancelled', 'declined'))
        OR (
          OLD.state = 'closed'
          AND NEW.state = 'closed'
          AND OLD.outcome_note IS NULL
          AND NEW.outcome_note IS NOT NULL
        )
      )
      BEGIN
        SELECT RAISE(ABORT, 'illegal shareholder meeting transition');
      END;

      CREATE TRIGGER shareholder_meetings_launch_immutable BEFORE UPDATE ON shareholder_meetings
      WHEN OLD.party_id != NEW.party_id
        OR OLD.id != NEW.id
        OR OLD.company_id != NEW.company_id
        OR OLD.challenge_template_id != NEW.challenge_template_id
        OR OLD.title != NEW.title
        OR OLD.description != NEW.description
        OR OLD.revision != NEW.revision
        OR OLD.launch_key != NEW.launch_key
        OR OLD.launch_request_json != NEW.launch_request_json
        OR OLD.launch_reason != NEW.launch_reason
        OR OLD.created_at != NEW.created_at
      BEGIN
        SELECT RAISE(ABORT, 'shareholder meeting launch fields are immutable');
      END;

      CREATE TRIGGER shareholder_meetings_finalized_immutable BEFORE UPDATE ON shareholder_meetings
      WHEN OLD.state != 'open' AND (
        OLD.finalized_at IS NOT NEW.finalized_at
        OR OLD.finalized_revision IS NOT NEW.finalized_revision
        OR OLD.finalize_action IS NOT NEW.finalize_action
        OR OLD.finalize_key IS NOT NEW.finalize_key
        OR OLD.finalize_request_json IS NOT NEW.finalize_request_json
        OR OLD.finalize_reason IS NOT NEW.finalize_reason
        OR OLD.result_json IS NOT NEW.result_json
      )
      BEGIN
        SELECT RAISE(ABORT, 'finalized shareholder meetings are immutable');
      END;

      CREATE TRIGGER shareholder_meetings_preserved BEFORE DELETE ON shareholder_meetings
      WHEN EXISTS (SELECT 1 FROM parties WHERE id = OLD.party_id)
      BEGIN
        SELECT RAISE(ABORT, 'shareholder meetings are preserved');
      END;

      CREATE TABLE shareholder_meeting_holders (
        party_id TEXT NOT NULL,
        meeting_id TEXT NOT NULL,
        participant_id TEXT NOT NULL,
        quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 9007199254740991),
        PRIMARY KEY (party_id, meeting_id, participant_id),
        FOREIGN KEY (party_id, meeting_id)
          REFERENCES shareholder_meetings(party_id, id) ON DELETE CASCADE,
        FOREIGN KEY (party_id, participant_id)
          REFERENCES participants(party_id, id) ON DELETE CASCADE
      ) STRICT;

      CREATE TRIGGER shareholder_meeting_holders_immutable BEFORE UPDATE ON shareholder_meeting_holders
      BEGIN
        SELECT RAISE(ABORT, 'shareholder meeting snapshots are immutable');
      END;

      CREATE TRIGGER shareholder_meeting_holders_preserved BEFORE DELETE ON shareholder_meeting_holders
      WHEN EXISTS (SELECT 1 FROM parties WHERE id = OLD.party_id)
      BEGIN
        SELECT RAISE(ABORT, 'shareholder meeting snapshots are immutable');
      END;

      CREATE TABLE shareholder_meeting_votes (
        party_id TEXT NOT NULL,
        meeting_id TEXT NOT NULL,
        participant_id TEXT NOT NULL,
        choice TEXT NOT NULL CHECK (choice IN ('yes', 'no', 'abstain')),
        vote_key TEXT NOT NULL CHECK (length(vote_key) BETWEEN 1 AND 128),
        request_json TEXT NOT NULL
          CHECK (json_valid(request_json) AND json_type(request_json) = 'object'),
        revision INTEGER NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991),
        created_at TEXT NOT NULL,
        PRIMARY KEY (party_id, meeting_id, participant_id),
        UNIQUE (party_id, revision),
        FOREIGN KEY (party_id, meeting_id, participant_id)
          REFERENCES shareholder_meeting_holders(party_id, meeting_id, participant_id)
          ON DELETE CASCADE
      ) STRICT;

      CREATE INDEX shareholder_meeting_votes_meeting
        ON shareholder_meeting_votes(party_id, meeting_id);

      CREATE TRIGGER shareholder_meeting_votes_open BEFORE INSERT ON shareholder_meeting_votes
      WHEN (SELECT state FROM shareholder_meetings WHERE party_id = NEW.party_id AND id = NEW.meeting_id) IS NOT 'open'
      BEGIN
        SELECT RAISE(ABORT, 'shareholder meeting is not open');
      END;

      CREATE TRIGGER shareholder_meeting_votes_immutable BEFORE UPDATE ON shareholder_meeting_votes
      BEGIN
        SELECT RAISE(ABORT, 'shareholder meeting votes are immutable');
      END;

      CREATE TRIGGER shareholder_meeting_votes_preserved BEFORE DELETE ON shareholder_meeting_votes
      WHEN EXISTS (SELECT 1 FROM parties WHERE id = OLD.party_id)
      BEGIN
        SELECT RAISE(ABORT, 'shareholder meeting votes are preserved');
      END;
    `,
  },
  {
    version: 11,
    sql: `
      ALTER TABLE games ADD COLUMN started_at TEXT;
      ALTER TABLE games ADD COLUMN closed_at TEXT;
      ALTER TABLE games ADD COLUMN cancelled_at TEXT;
      ALTER TABLE games ADD COLUMN start_key TEXT
        CHECK (start_key IS NULL OR length(start_key) BETWEEN 1 AND 128);
      ALTER TABLE games ADD COLUMN start_request_json TEXT
        CHECK (start_request_json IS NULL OR (
          json_valid(start_request_json) AND json_type(start_request_json) = 'object'
        ));
      ALTER TABLE games ADD COLUMN close_key TEXT
        CHECK (close_key IS NULL OR length(close_key) BETWEEN 1 AND 128);
      ALTER TABLE games ADD COLUMN close_request_json TEXT
        CHECK (close_request_json IS NULL OR (
          json_valid(close_request_json) AND json_type(close_request_json) = 'object'
        ));
      ALTER TABLE games ADD COLUMN cancel_key TEXT
        CHECK (cancel_key IS NULL OR length(cancel_key) BETWEEN 1 AND 128);
      ALTER TABLE games ADD COLUMN cancel_request_json TEXT
        CHECK (cancel_request_json IS NULL OR (
          json_valid(cancel_request_json) AND json_type(cancel_request_json) = 'object'
        ));

      CREATE UNIQUE INDEX games_start_key ON games(party_id, start_key)
        WHERE start_key IS NOT NULL;
      CREATE UNIQUE INDEX games_close_key ON games(party_id, close_key)
        WHERE close_key IS NOT NULL;
      CREATE UNIQUE INDEX games_cancel_key ON games(party_id, cancel_key)
        WHERE cancel_key IS NOT NULL;
      CREATE UNIQUE INDEX games_one_active_activity ON games(party_id)
        WHERE started_at IS NOT NULL
          AND closed_at IS NULL
          AND state != 'cancelled';

      CREATE TRIGGER games_lifecycle BEFORE UPDATE OF state ON games
      WHEN NOT (
        OLD.state = NEW.state
        OR (OLD.state = 'announced' AND NEW.state IN ('settled', 'cancelled'))
      )
      BEGIN
        SELECT RAISE(ABORT, 'illegal game state transition');
      END;

      CREATE TRIGGER games_activity_immutable BEFORE UPDATE ON games
      WHEN OLD.party_id != NEW.party_id
        OR OLD.id != NEW.id
        OR OLD.name != NEW.name
        OR OLD.created_at != NEW.created_at
        OR (OLD.settled_at IS NOT NULL AND OLD.settled_at IS NOT NEW.settled_at)
        OR OLD.creation_key IS NOT NEW.creation_key
        OR (OLD.started_at IS NOT NULL AND OLD.started_at IS NOT NEW.started_at)
        OR (OLD.start_key IS NOT NULL AND OLD.start_key IS NOT NEW.start_key)
        OR (OLD.start_request_json IS NOT NULL
          AND OLD.start_request_json IS NOT NEW.start_request_json)
        OR (OLD.cancelled_at IS NOT NULL AND OLD.cancelled_at IS NOT NEW.cancelled_at)
        OR (OLD.cancel_key IS NOT NULL AND OLD.cancel_key IS NOT NEW.cancel_key)
        OR (OLD.cancel_request_json IS NOT NULL
          AND OLD.cancel_request_json IS NOT NEW.cancel_request_json)
        OR (OLD.closed_at IS NOT NULL AND OLD.closed_at IS NOT NEW.closed_at)
        OR (OLD.close_key IS NOT NULL AND OLD.close_key IS NOT NEW.close_key)
        OR (OLD.close_request_json IS NOT NULL
          AND OLD.close_request_json IS NOT NEW.close_request_json)
      BEGIN
        SELECT RAISE(ABORT, 'game activity fields are immutable');
      END;
    `,
  },
  {
    version: 12,
    sql: `
      CREATE TABLE party_restarts (
        source_party_id TEXT PRIMARY KEY REFERENCES parties(id) ON DELETE CASCADE,
        next_party_id TEXT NOT NULL UNIQUE REFERENCES parties(id) ON DELETE CASCADE,
        idempotency_key TEXT NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 128),
        request_json TEXT NOT NULL
          CHECK (json_valid(request_json) AND json_type(request_json) = 'object'),
        share_next_game INTEGER NOT NULL DEFAULT 0 CHECK (share_next_game IN (0, 1)),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        CHECK (source_party_id != next_party_id)
      ) STRICT;

      CREATE TRIGGER party_restarts_immutable BEFORE UPDATE ON party_restarts
      WHEN OLD.source_party_id != NEW.source_party_id
        OR OLD.next_party_id != NEW.next_party_id
        OR OLD.idempotency_key != NEW.idempotency_key
        OR OLD.request_json != NEW.request_json
        OR OLD.created_at != NEW.created_at
      BEGIN
        SELECT RAISE(ABORT, 'party restart link is immutable');
      END;

      CREATE TRIGGER party_restarts_preserved BEFORE DELETE ON party_restarts
      WHEN EXISTS (SELECT 1 FROM parties WHERE id = OLD.source_party_id)
      BEGIN
        SELECT RAISE(ABORT, 'party restart link is preserved');
      END;
    `,
  },
  {
    version: 13,
    sql: `
      CREATE TABLE game_results_v13 (
        party_id TEXT NOT NULL,
        game_id TEXT NOT NULL,
        company_id TEXT NOT NULL,
        outcome TEXT NOT NULL CHECK (outcome IN (
          'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh',
          'eighth', 'ninth', 'tenth', 'last', 'personal_record', 'duel', 'custom'
        )),
        impact_bps INTEGER
          CHECK (impact_bps IS NULL OR impact_bps BETWEEN -10000 AND 10000),
        last_place INTEGER NOT NULL DEFAULT 0 CHECK (last_place IN (0, 1)),
        last_place_choice TEXT
          CHECK (last_place_choice IS NULL OR last_place_choice IN ('rank', 'penalty')),
        PRIMARY KEY (party_id, game_id, company_id),
        FOREIGN KEY (party_id, game_id) REFERENCES games(party_id, id) ON DELETE CASCADE,
        FOREIGN KEY (party_id, company_id) REFERENCES companies(party_id, id) ON DELETE CASCADE,
        CHECK ((last_place = 1) = (last_place_choice IS NOT NULL))
      ) STRICT;

      INSERT INTO game_results_v13 (
        rowid, party_id, game_id, company_id, outcome, impact_bps,
        last_place, last_place_choice
      )
      SELECT rowid, party_id, game_id, company_id, outcome, NULL, 0, NULL
      FROM game_results ORDER BY rowid;

      DROP TABLE game_results;
      ALTER TABLE game_results_v13 RENAME TO game_results;
      CREATE INDEX game_results_company ON game_results(party_id, company_id);
    `,
  },
  {
    version: 14,
    sql: `
      CREATE TABLE party_music (
        party_id TEXT PRIMARY KEY REFERENCES parties(id) ON DELETE CASCADE,
        invitation_url TEXT
          CHECK (invitation_url IS NULL OR length(invitation_url) BETWEEN 1 AND 2048),
        panel_enabled INTEGER NOT NULL DEFAULT 0 CHECK (panel_enabled IN (0, 1)),
        updated_at TEXT NOT NULL,
        CHECK (panel_enabled = 0 OR invitation_url IS NOT NULL)
      ) STRICT;
    `,
  },
  {
    version: 15,
    sql: `
      CREATE TABLE activity_leaderboard_snapshots (
        party_id TEXT NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
        game_id TEXT NOT NULL,
        revision INTEGER NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991),
        captured_at TEXT NOT NULL,
        standings_json TEXT NOT NULL
          CHECK (json_valid(standings_json) AND json_type(standings_json) = 'array'),
        PRIMARY KEY (party_id, game_id),
        UNIQUE (party_id, revision),
        FOREIGN KEY (party_id, game_id) REFERENCES games(party_id, id) ON DELETE CASCADE
      ) STRICT;

      CREATE TRIGGER activity_leaderboard_snapshots_immutable
      BEFORE UPDATE ON activity_leaderboard_snapshots
      BEGIN
        SELECT RAISE(ABORT, 'leaderboard snapshots are immutable');
      END;

      CREATE TRIGGER activity_leaderboard_snapshots_preserved
      BEFORE DELETE ON activity_leaderboard_snapshots
      WHEN EXISTS (SELECT 1 FROM parties WHERE id = OLD.party_id)
      BEGIN
        SELECT RAISE(ABORT, 'leaderboard snapshots are preserved');
      END;
    `,
  },
  {
    version: 16,
    sql: `
      CREATE TABLE market_index_openings (
        party_id TEXT PRIMARY KEY REFERENCES parties(id) ON DELETE CASCADE,
        opened_revision INTEGER NOT NULL
          CHECK (opened_revision BETWEEN 0 AND 9007199254740991),
        opened_at TEXT NOT NULL
      ) STRICT;

      CREATE TABLE market_index_members (
        party_id TEXT NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
        company_id TEXT NOT NULL,
        initial_quote INTEGER NOT NULL
          CHECK (initial_quote BETWEEN 1 AND 9007199254740991),
        ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
        added_at TEXT NOT NULL,
        PRIMARY KEY (party_id, company_id),
        UNIQUE (party_id, ordinal),
        FOREIGN KEY (party_id, company_id)
          REFERENCES companies(party_id, id) ON DELETE CASCADE
      ) STRICT;

      INSERT INTO market_index_members (
        party_id, company_id, initial_quote, ordinal, added_at
      )
      SELECT c.party_id, c.id, c.initial_quote,
        ROW_NUMBER() OVER (
          PARTITION BY c.party_id ORDER BY c.name_key, c.id
        ) - 1,
        p.created_at
      FROM companies AS c
      JOIN parties AS p ON p.id = c.party_id
      WHERE p.state != 'lobby';

      INSERT INTO market_index_openings (
        party_id, opened_revision, opened_at
      )
      SELECT p.id,
        COALESCE((
          SELECT MIN(event.revision) FROM market_events AS event
          WHERE event.party_id = p.id
            AND event.kind = 'status'
            AND json_extract(event.request_json, '$.state') = 'open'
        ), 0),
        COALESCE((
          SELECT event.created_at FROM market_events AS event
          WHERE event.party_id = p.id
            AND event.kind = 'status'
            AND json_extract(event.request_json, '$.state') = 'open'
          ORDER BY event.revision
          LIMIT 1
        ), p.created_at)
      FROM parties AS p
      WHERE p.state != 'lobby';

      CREATE TRIGGER market_index_openings_immutable
      BEFORE UPDATE ON market_index_openings
      BEGIN
        SELECT RAISE(ABORT, 'market index opening is immutable');
      END;

      CREATE TRIGGER market_index_openings_preserved
      BEFORE DELETE ON market_index_openings
      WHEN EXISTS (SELECT 1 FROM parties WHERE id = OLD.party_id)
      BEGIN
        SELECT RAISE(ABORT, 'market index opening is preserved');
      END;

      CREATE TRIGGER market_index_members_frozen
      BEFORE INSERT ON market_index_members
      WHEN EXISTS (
        SELECT 1 FROM market_index_openings WHERE party_id = NEW.party_id
      )
      BEGIN
        SELECT RAISE(ABORT, 'market index membership is frozen');
      END;

      CREATE TRIGGER market_index_members_immutable
      BEFORE UPDATE ON market_index_members
      BEGIN
        SELECT RAISE(ABORT, 'market index membership is immutable');
      END;

      CREATE TRIGGER market_index_members_preserved
      BEFORE DELETE ON market_index_members
      WHEN EXISTS (SELECT 1 FROM parties WHERE id = OLD.party_id)
      BEGIN
        SELECT RAISE(ABORT, 'market index membership is preserved');
      END;
    `,
  },
] as const;
