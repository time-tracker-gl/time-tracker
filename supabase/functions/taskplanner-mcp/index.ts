// Supabase Edge Function: MCP server for meinGPT (see handler.ts).
// Deploy with JWT verification switched OFF for this function – meinGPT
// authenticates with the personal key from the app, not a Supabase login.
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase at
// runtime; the service role is needed to look up the key's owner, so every
// query below is explicitly limited to that user.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { handle, type Db } from './handler.ts';

const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const db: Db = {
  async findToken(hash) {
    const { data, error } = await admin.from('api_tokens').select('id, user_id').eq('token_hash', hash).maybeSingle();
    if (error) throw error;
    return data;
  },
  async touchToken(id) {
    await admin.from('api_tokens').update({ last_used_at: new Date().toISOString() }).eq('id', id);
  },
  async openTodos(userId) {
    const { data, error } = await admin
      .from('todos')
      .select('id, title, category, project_id, planned_min, urgency, importance, due_date, today_day, customer, goal, deliverable, checklist, archived')
      .eq('user_id', userId)
      .eq('archived', false);
    if (error) throw error;
    return data ?? [];
  },
  async projects(userId) {
    const { data, error } = await admin.from('projects').select('id, name, category, archived').eq('user_id', userId).eq('archived', false);
    if (error) throw error;
    return data ?? [];
  },
  async insertInbox(userId, rows) {
    const { error } = await admin.from('ai_inbox').insert(rows.map((r) => ({ ...r, user_id: userId })));
    if (error) throw error;
  },
};

Deno.serve((req) => handle(req, db));
