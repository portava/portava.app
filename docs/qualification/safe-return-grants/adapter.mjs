// Use the application's start, stop, expiry and recipient projection. Only the
// transport and synthetic display data are substituted. PG provides actual rows.
import assert from 'node:assert/strict';

const allowed = new Set(['id','session_id','user_id','recipient_user_id','recipient_contact_id','status','expires_at','stopped_at','event_type','metadata']);
export function gateway(client) {
  return {from(table) {
    const values = [], filters = [];
    const param = value => {values.push(value); return '$'+values.length;};
    const column = name => {assert.ok(allowed.has(name), name); return name;};
    let write, projection;
    const query = {
      insert(row) {
        const cols = Object.keys(row).map(column);
        write = `insert into ${table} (${cols.join(',')}) values (${Object.values(row).map(param).join(',')})`;
        return query;
      },
      update(patch) {
        write = `update ${table} set ${Object.entries(patch).map(([k,v]) => column(k)+'='+param(v)).join(',')}`;
        return query;
      },
      select(fields) {projection = fields; return query;},
      eq(k,v) {filters.push(column(k)+'='+param(v)); return query;},
      lt(k,v) {filters.push(column(k)+'<'+param(v)); return query;},
      then(resolve,reject) {return execute(false).then(resolve,reject);},
      maybeSingle() {return execute(false);},
      single() {return execute(true);},
    };
    async function execute(required) {
      if (table==='user_location_state') return {data:{city:'Test City',country:'Fixture'}};
      if (table==='profiles') return {data:null};
      assert.ok(table==='safe_return_live_shares' || table==='safe_return_events');
      let sql;
      if (write) {
        const filter = filters.length ? ' where '+filters.join(' and ') : '';
        sql = write+filter+' returning to_jsonb('+table+'.*) as result';
      } else {
        assert.equal(table,'safe_return_live_shares');
        assert.match(projection,/session:safe_return_sessions!/);
        assert.match(projection,/contact:safe_return_contacts!/);
        assert.deepEqual(filters,['id=$1']);
        sql = `select to_jsonb(g)||jsonb_build_object('session',to_jsonb(s),'contact',to_jsonb(c)) as result
          from safe_return_live_shares g left join safe_return_sessions s on s.id=g.session_id
          left join safe_return_contacts c on c.id=g.recipient_contact_id where g.id=$1`;
      }
      const {rows} = await client.query(sql,values);
      assert.ok(rows.length<=1);
      return {data:rows[0]?.result??null,error:!rows.length && required ? {code:'PGRST116'} : null};
    }
    return query;
  }};
}
