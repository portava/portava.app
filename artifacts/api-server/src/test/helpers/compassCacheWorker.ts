// Run the real handler in a separate process. Only database operations
// cross IPC. The parent owns the test rows and neither process has a URL.
import { once } from "node:events";
import type { SupabaseClient } from "@supabase/supabase-js";
import { _setTestClient } from "../../lib/http.js";
import { invoke } from "./compassCacheRoute.js";

async function main() {
  globalThis.fetch = async () => { throw new Error("No network in Compass test worker"); };
  const [userId] = await once(process,"message");
  let query = 0;
  const db = {
    auth: { getUser: async () => ({data:{user:{id:userId}},error:null}) },
    from(table: string) {
      const calls: unknown[] = [];
      const builder: unknown = new Proxy({}, {
        get(_target, method) {
          if (method === "then") return async (resolve: (result: unknown) => void) => {
            const id = ++query;
            const reply = new Promise(done => {
              const listener = (message: {id:number; result:unknown}) => {
                if (message.id === id) { process.off("message",listener); done(message.result); }
              };
              process.on("message",listener);
            });
            process.send!({id,table,calls});
            resolve(await reply);
          };
          return (...args: unknown[]) => { calls.push([method,...args]); return builder; };
        },
      });
      return builder;
    },
  };
  _setTestClient(db as unknown as SupabaseClient,true);
  const result = await invoke("settings",200,undefined,{},{
    use_location:false, use_chosen_city:false, use_trip_data:false, use_saved_items:false, use_history:false,
    show_buddy_recommendations:false, show_people_recommendations:false, allow_smart_notifications:false,
  });
  process.send!({done:true,result,pid:process.pid});
  process.disconnect();
}
void main().catch(err => { console.error(err); process.exitCode = 1; process.disconnect(); });
