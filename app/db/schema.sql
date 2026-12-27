-- Empty synthetic database only. The migration runner validates the target first.
PRAGMA application_id = 0x43573254;
PRAGMA user_version = 6;
CREATE TABLE config(
  env TEXT PRIMARY KEY CHECK(env='v103_synthetic'),
  policy_hash TEXT CHECK(length(policy_hash)=64)
) STRICT;
INSERT INTO config(env) VALUES('v103_synthetic');

CREATE TABLE users(
  uid TEXT PRIMARY KEY,
  quota_alias TEXT NOT NULL UNIQUE,
  created INTEGER NOT NULL,
  version INTEGER NOT NULL DEFAULT 0 CHECK(version>=0),
  personalize INTEGER NOT NULL DEFAULT 0 CHECK(personalize IN (0,1))
) STRICT;
CREATE TABLE sessions(
  sid TEXT PRIMARY KEY,
  uid TEXT REFERENCES users ON DELETE SET NULL,
  token_hash TEXT UNIQUE CHECK(length(token_hash)=64 AND token_hash NOT GLOB '*[^a-f0-9]*'),
  opened_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK(expires_at>opened_at),
  state TEXT NOT NULL CHECK(state IN ('open','closed','revoked','expired')),
  audience TEXT NOT NULL DEFAULT 'tech' CHECK(audience IN ('tech','demo','live')),
  UNIQUE(uid,sid),
  CHECK((state='open')=(token_hash IS NOT NULL)),
  CHECK(state!='open' OR uid IS NOT NULL)
) STRICT;
CREATE INDEX session_expiry ON sessions(expires_at) WHERE state='open';
CREATE UNIQUE INDEX single_open_session ON sessions(uid) WHERE state='open';
CREATE TABLE budgets(
  id TEXT PRIMARY KEY,
  uid TEXT REFERENCES users ON DELETE SET NULL,
  sid TEXT NOT NULL REFERENCES sessions,
  mode TEXT NOT NULL CHECK(mode IN ('quick','itinerary')),
  opened INTEGER NOT NULL,
  UNIQUE(uid,id), UNIQUE(sid,id),
  FOREIGN KEY(uid,sid) REFERENCES sessions(uid,sid)
) STRICT;
CREATE TABLE operations(
  bid TEXT REFERENCES budgets,
  op TEXT UNIQUE,
  revision TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK(purpose IN ('plan','map','save','execution')),
  last_index INTEGER NOT NULL DEFAULT 0 CHECK(last_index>=0),
  walk_action TEXT CHECK(walk_action IN ('start','arrive','next','finish','early','cancel')),
  walk_version INTEGER CHECK(walk_version>=0),
  CHECK((purpose='execution')=(walk_action IS NOT NULL)),
  CHECK((purpose='execution')=(walk_version IS NOT NULL)),
  UNIQUE(bid,walk_version),
  PRIMARY KEY(bid,op)
) STRICT;
CREATE TABLE plan_checks(
  bid TEXT PRIMARY KEY REFERENCES budgets,
  revision TEXT NOT NULL UNIQUE,
  profile_version INTEGER NOT NULL CHECK(profile_version>=0),
  expires INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN
    ('DRAFT','READY','CHECKING','GRANTED','CONFIRMED','REVOKED','FAILED','INTERRUPTED')),
  current_op TEXT NOT NULL,
  confirm_hash TEXT CHECK(length(confirm_hash)=64 AND confirm_hash NOT GLOB '*[^a-f0-9]*'),
  FOREIGN KEY(bid,current_op) REFERENCES operations(bid,op),
  CHECK((state IN ('GRANTED','CONFIRMED'))=(confirm_hash IS NOT NULL))
) STRICT;
CREATE INDEX plan_expiry ON plan_checks(state,expires);
CREATE TRIGGER valid_plan BEFORE INSERT ON plan_checks
WHEN NEW.state!='DRAFT' OR NOT EXISTS (
  SELECT 1 FROM budgets b JOIN sessions s ON b.sid=s.sid
  WHERE b.id=NEW.bid AND b.uid=s.uid AND s.state='open'
    AND NEW.expires>b.opened AND NEW.expires<=s.expires_at
)
BEGIN SELECT RAISE(ABORT,'invalid plan'); END;
CREATE TRIGGER immutable_receipt BEFORE UPDATE ON plan_checks WHEN OLD.state='CONFIRMED'
BEGIN SELECT RAISE(ABORT,'confirmed'); END;

CREATE TABLE attempts(
  bid TEXT REFERENCES budgets,
  op TEXT,
  attempt_id TEXT NOT NULL UNIQUE,
  seq INTEGER NOT NULL CHECK(seq>0),
  kind TEXT NOT NULL CHECK(kind IN ('text','around','walk','llm','coord_convert')),
  status TEXT NOT NULL CHECK(status IN ('pending','ok','failed','unknown')),
  PRIMARY KEY(bid,op), UNIQUE(bid,seq)
) STRICT;
CREATE TABLE rejected_walks(
  bid TEXT,
  op TEXT,
  PRIMARY KEY(bid,op),
  FOREIGN KEY(bid,op) REFERENCES attempts(bid,op) ON UPDATE CASCADE ON DELETE CASCADE
) STRICT;
CREATE TRIGGER valid_rejection BEFORE INSERT ON rejected_walks
WHEN NOT EXISTS (SELECT 1 FROM attempts WHERE bid=NEW.bid AND op=NEW.op AND kind='walk' AND status='failed')
BEGIN SELECT RAISE(ABORT,'invalid walk rejection'); END;
CREATE TRIGGER walk_required BEFORE UPDATE OF state ON plan_checks
WHEN NEW.state='GRANTED' AND (OLD.state!='CHECKING' OR NOT EXISTS (
  SELECT 1 FROM attempts WHERE bid=NEW.bid AND kind='walk' AND status='ok'
))
BEGIN SELECT RAISE(ABORT,'walk required'); END;

-- One durable unit per applicable scope. No refund path, even on failure.
CREATE TABLE quota_scopes(
  scope_id TEXT PRIMARY KEY,
  level TEXT NOT NULL CHECK(level IN ('project','user','session','business')),
  subject_ref TEXT NOT NULL,
  resource TEXT NOT NULL CHECK(resource IN
    ('text','around','walk','llm','location','coord_convert','map_init','map_direct','map_proxy')),
  cap INTEGER NOT NULL CHECK(cap>=0),
  UNIQUE(level,subject_ref,resource)
) STRICT;
CREATE TABLE quota_reservations(
  scope_id TEXT REFERENCES quota_scopes,
  dispatch_id TEXT,
  sid TEXT NOT NULL,
  bid TEXT NOT NULL,
  attempt_id TEXT REFERENCES attempts(attempt_id) ON DELETE SET NULL,
  state TEXT NOT NULL CHECK(state IN ('pending','ok','failed','unknown')),
  reserved_at INTEGER NOT NULL,
  settled_at INTEGER CHECK(settled_at>=reserved_at),
  PRIMARY KEY(scope_id,dispatch_id),
  FOREIGN KEY(sid,bid) REFERENCES budgets(sid,id),
  CHECK((state='pending')=(settled_at IS NULL))
) STRICT;
CREATE INDEX dispatch_owner ON quota_reservations(sid,dispatch_id);
CREATE INDEX pending_action ON quota_reservations(bid) WHERE state='pending';
CREATE INDEX attempt_refs ON quota_reservations(attempt_id) WHERE attempt_id IS NOT NULL;

CREATE TABLE trips(
  id TEXT PRIMARY KEY,
  uid TEXT NOT NULL REFERENCES users ON DELETE CASCADE,
  bid TEXT NOT NULL UNIQUE,
  saved_at INTEGER NOT NULL,
  walk_state TEXT NOT NULL CHECK(walk_state IN
    ('CONFIRMED','WALKING','ARRIVED','FINISHED','ENDED_EARLY','CANCELLED','EXPIRED')),
  walk_version INTEGER NOT NULL DEFAULT 0 CHECK(walk_version>=0),
  stop_count INTEGER NOT NULL CHECK(stop_count BETWEEN 0 AND 9),
  stop_index INTEGER NOT NULL DEFAULT 0 CHECK(stop_index BETWEEN 0 AND stop_count),
  walk_expires INTEGER NOT NULL CHECK(walk_expires>=saved_at),
  started_at INTEGER CHECK(started_at>=saved_at AND started_at<walk_expires),
  ended_at INTEGER CHECK(ended_at>=coalesce(started_at,saved_at)),
  version INTEGER NOT NULL DEFAULT 0 CHECK(version>=0),
  withdrawn INTEGER NOT NULL DEFAULT 0 CHECK(withdrawn IN (0,1)),
  ratings TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(ratings) AND json_type(ratings)='object'),
  first_feedback INTEGER CHECK(first_feedback>0),
  FOREIGN KEY(uid,bid) REFERENCES budgets(uid,id),
  CHECK(withdrawn=0 OR ratings='{}'),
  CHECK((version=0)=(first_feedback IS NULL)),
  CHECK(version=0 OR walk_state IN ('FINISHED','ENDED_EARLY')),
  CHECK(walk_state='EXPIRED' OR (stop_count>0 AND walk_expires>saved_at)),
  CHECK((stop_index=0)=(started_at IS NULL)),
  CHECK((walk_state IN ('CONFIRMED','WALKING','ARRIVED'))=(ended_at IS NULL)),
  CHECK(walk_state!='CONFIRMED' OR (stop_index=0 AND walk_version=0)),
  CHECK(walk_state IN ('CONFIRMED','CANCELLED','EXPIRED') OR stop_index>0),
  CHECK(walk_state!='FINISHED' OR stop_index=stop_count)
) STRICT;
CREATE INDEX trip_history ON trips(uid,saved_at);
CREATE INDEX walk_deadline ON trips(walk_expires) WHERE ended_at IS NULL;
CREATE TRIGGER clear_walk AFTER DELETE ON trips BEGIN
  DELETE FROM operations WHERE bid=OLD.bid AND purpose='execution';
END;
CREATE TRIGGER valid_trip BEFORE INSERT ON trips
WHEN NOT EXISTS (
  SELECT 1 FROM budgets b JOIN plan_checks p ON p.bid=b.id JOIN users u ON u.uid=b.uid
  WHERE b.id=NEW.bid AND b.uid=NEW.uid AND p.state='GRANTED' AND u.version=p.profile_version
    AND NEW.walk_expires<=(SELECT expires_at FROM sessions WHERE sid=b.sid)
    AND NEW.saved_at>=b.opened AND NEW.saved_at<p.expires
)
BEGIN SELECT RAISE(ABORT,'invalid receipt'); END;
-- Revisions only, never keep superseded ratings.
CREATE TABLE events(
  trip TEXT REFERENCES trips ON DELETE CASCADE,
  revision INTEGER CHECK(revision>0),
  withdrawn INTEGER NOT NULL CHECK(withdrawn IN (0,1)),
  PRIMARY KEY(trip,revision)
) STRICT;
CREATE TABLE route_feedback(
  trip_id TEXT PRIMARY KEY REFERENCES trips ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK(revision>0),
  stars INTEGER CHECK(stars BETWEEN 1 AND 5),
  pace_feel TEXT CHECK(pace_feel IN ('fast','right','slow')),
  too_much_backtrack INTEGER CHECK(too_much_backtrack IN (0,1)),
  withdrawn INTEGER NOT NULL CHECK(withdrawn IN (0,1)),
  -- v6. Optional user feedback only. Station ordinals and suggested total minutes, never POIs.
  stay_feedback TEXT CHECK(stay_feedback IS NULL OR (
    length(stay_feedback)<=512 AND json_valid(stay_feedback) AND json_type(stay_feedback)='object'
    AND coalesce(json_extract(stay_feedback,'$.fit') IN ('short','right','long'),0)
    AND coalesce(json_type(stay_feedback,'$.stations')='array',0)
    AND json_array_length(stay_feedback,'$.stations')<=9
    AND (json_extract(stay_feedback,'$.fit')='short' OR json_array_length(stay_feedback,'$.stations')=0)
  )),
  CHECK((withdrawn=0 AND (stars IS NOT NULL OR pace_feel IS NOT NULL OR too_much_backtrack IS NOT NULL OR stay_feedback IS NOT NULL))
    OR (withdrawn=1 AND stars IS NULL AND pace_feel IS NULL AND too_much_backtrack IS NULL AND stay_feedback IS NULL))
) STRICT;
CREATE TABLE user_preferences(
  uid TEXT REFERENCES users ON DELETE CASCADE,
  pref_key TEXT,
  value TEXT NOT NULL,
  PRIMARY KEY(uid,pref_key),
  CHECK((pref_key IN ('history','water','quiet','market','craft','garden') AND value IN ('like','neutral','dislike'))
    OR (pref_key='pace' AND value IN ('brisk','standard','leisurely'))
    OR (pref_key='avoid_backtrack' AND value IN ('yes','no')))
) STRICT;
CREATE TRIGGER experience_requires_end BEFORE INSERT ON route_feedback
WHEN NOT EXISTS (SELECT 1 FROM trips WHERE id=NEW.trip_id AND walk_state IN ('FINISHED','ENDED_EARLY'))
BEGIN SELECT RAISE(ABORT,'unfinished trip'); END;

-- Version 3. Consent and retention are independent of a short session.
CREATE TABLE guest_credentials(
  uid TEXT PRIMARY KEY REFERENCES users ON DELETE CASCADE,
  token_hash TEXT UNIQUE CHECK(length(token_hash)=64 AND token_hash NOT GLOB '*[^a-f0-9]*'),
  audience TEXT NOT NULL CHECK(audience IN ('demo','live')),
  issued_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK(expires_at>issued_at),
  revoked_at INTEGER CHECK(revoked_at>=issued_at),
  CHECK((revoked_at IS NULL)=(token_hash IS NOT NULL))
) STRICT;
CREATE INDEX guest_expiry ON guest_credentials(expires_at);

CREATE UNIQUE INDEX trip_owner ON trips(uid,id);
CREATE TABLE walk_requests(
  request_id TEXT PRIMARY KEY,
  uid TEXT NOT NULL REFERENCES users ON DELETE CASCADE,
  draft TEXT NOT NULL CHECK(length(draft)<=4096 AND json_valid(draft) AND json_type(draft)='object'),
  status TEXT NOT NULL CHECK(status IN ('pending','recheck','in_progress','finished','cancelled')),
  version INTEGER NOT NULL DEFAULT 1 CHECK(version>=1),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL CHECK(updated_at>=created_at),
  expires_at INTEGER NOT NULL CHECK(expires_at>created_at),
  trip_id TEXT UNIQUE,
  preference TEXT CHECK(preference IS NULL OR (length(preference)<=8192 AND json_valid(preference) AND json_type(preference)='object')),
  FOREIGN KEY(uid,trip_id) REFERENCES trips(uid,id) ON DELETE CASCADE,
  CHECK(status NOT IN ('in_progress','finished') OR trip_id IS NOT NULL),
  CHECK(status!='pending' OR trip_id IS NULL)
) STRICT;
CREATE INDEX request_history ON walk_requests(uid,updated_at);
CREATE INDEX request_expiry ON walk_requests(expires_at);
CREATE TRIGGER complete_request AFTER UPDATE OF walk_state ON trips
WHEN NEW.walk_state IN ('FINISHED','ENDED_EARLY','CANCELLED','EXPIRED')
BEGIN
  UPDATE walk_requests
    SET status=CASE NEW.walk_state WHEN 'CANCELLED' THEN 'cancelled' WHEN 'EXPIRED' THEN 'recheck' ELSE 'finished' END,
        updated_at=max(updated_at,NEW.ended_at), version=version+1
    WHERE uid=NEW.uid AND trip_id=NEW.id AND status='in_progress';
END;

-- Version 4. Only canonical form fields. No copies of the execution state,
-- rating content, raw conversation, provider results, location or credentials.
CREATE TABLE trip_snapshots(
  trip_id TEXT PRIMARY KEY REFERENCES trips(id) ON DELETE CASCADE,
  draft TEXT CHECK(draft IS NULL OR (length(draft)<=4096 AND json_valid(draft) AND json_type(draft)='object')),
  preference TEXT CHECK(preference IS NULL OR (length(preference)<=8192 AND json_valid(preference) AND json_type(preference)='object'))
) STRICT;

-- Version 5. The two optional preference columns above are historical copies.
-- Only an owned, current profile can be used to plan again.
CREATE TABLE preference_profiles(
  id TEXT PRIMARY KEY,
  uid TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 24),
  pace TEXT NOT NULL CHECK(pace IN ('slow','normal','brisk')),
  crowd TEXT NOT NULL CHECK(crowd IN ('avoid','neutral','lively')),
  novelty TEXT NOT NULL CHECK(novelty IN ('interest','balanced','explore')),
  version INTEGER NOT NULL DEFAULT 1 CHECK(version>=1),
  selected INTEGER NOT NULL DEFAULT 0 CHECK(selected IN (0,1))
) STRICT;
CREATE INDEX profiles_owner ON preference_profiles(uid);
CREATE UNIQUE INDEX single_selected_profile ON preference_profiles(uid) WHERE selected=1;
CREATE TABLE preference_criteria(
  profile_id TEXT REFERENCES preference_profiles(id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK(position BETWEEN 1 AND 8),
  interest_key TEXT CHECK(interest_key IN
    ('historic','modern','street','garden','water','market','food','photo','art','industrial','bookstore','commerce')),
  label TEXT NOT NULL CHECK(length(label) BETWEEN 1 AND 40),
  weight INTEGER NOT NULL CHECK(weight BETWEEN 1 AND 5),
  category TEXT NOT NULL CHECK(length(category) BETWEEN 1 AND 80),
  keywords TEXT NOT NULL CHECK(json_valid(keywords) AND json_type(keywords)='array'
    AND json_array_length(keywords)>0 AND length(keywords)<=1024),
  evidence TEXT NOT NULL CHECK(length(evidence) BETWEEN 1 AND 240),
  confirmed INTEGER NOT NULL CHECK(confirmed=1),
  PRIMARY KEY(profile_id,interest_key),
  UNIQUE(profile_id,position)
) STRICT;
