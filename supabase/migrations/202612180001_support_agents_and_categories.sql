alter table public.conversations
  add column if not exists category text;

alter table public.conversations
  add column if not exists sentiment text;

alter table public.conversations
  add column if not exists urgency text;

alter table public.conversations
  drop constraint if exists conversations_category_check;

alter table public.conversations
  add constraint conversations_category_check
  check (
    category is null
    or category in ('Shipping', 'Refunds', 'Product', 'Account', 'Cancellation', 'Other')
  );

alter table public.conversations
  drop constraint if exists conversations_sentiment_check;

alter table public.conversations
  add constraint conversations_sentiment_check
  check (sentiment is null or sentiment in ('Positive', 'Neutral', 'Negative'));

alter table public.conversations
  drop constraint if exists conversations_urgency_check;

alter table public.conversations
  add constraint conversations_urgency_check
  check (urgency is null or urgency in ('Low', 'Normal', 'High', 'Urgent'));

create index if not exists messages_conversation_created_at_idx
  on public.messages (conversation_id, created_at);

do $$
declare
  existing_policies text;
begin
  select string_agg(format('%I on %I.%I', policyname, schemaname, tablename), ', ')
    into existing_policies
  from pg_policies
  where schemaname = 'public'
    and tablename in ('customers', 'conversations', 'messages', 'notes')
    and policyname not in (
      'support_agents_manage_customers',
      'support_agents_manage_conversations',
      'support_agents_manage_messages',
      'support_agents_manage_notes'
    );

  if existing_policies is not null then
    raise exception 'Review existing RLS policies before applying this migration: %', existing_policies
      using hint = 'Reconcile existing access rules with the support-agent policies, then rerun the migration.';
  end if;
end
$$;

alter table public.customers enable row level security;
alter table public.conversations enable row level security;
alter table public.messages enable row level security;
alter table public.notes enable row level security;

drop policy if exists support_agents_manage_customers on public.customers;
create policy support_agents_manage_customers
  on public.customers
  for all
  to authenticated
  using ((auth.jwt() -> 'app_metadata' ->> 'role') = 'support_agent')
  with check ((auth.jwt() -> 'app_metadata' ->> 'role') = 'support_agent');

drop policy if exists support_agents_manage_conversations on public.conversations;
create policy support_agents_manage_conversations
  on public.conversations
  for all
  to authenticated
  using ((auth.jwt() -> 'app_metadata' ->> 'role') = 'support_agent')
  with check ((auth.jwt() -> 'app_metadata' ->> 'role') = 'support_agent');

drop policy if exists support_agents_manage_messages on public.messages;
create policy support_agents_manage_messages
  on public.messages
  for all
  to authenticated
  using ((auth.jwt() -> 'app_metadata' ->> 'role') = 'support_agent')
  with check ((auth.jwt() -> 'app_metadata' ->> 'role') = 'support_agent');

drop policy if exists support_agents_manage_notes on public.notes;
create policy support_agents_manage_notes
  on public.notes
  for all
  to authenticated
  using ((auth.jwt() -> 'app_metadata' ->> 'role') = 'support_agent')
  with check ((auth.jwt() -> 'app_metadata' ->> 'role') = 'support_agent');
