create schema if not exists noah_private;
revoke all on schema noah_private from public,anon,authenticated;
create table if not exists noah_private.admins(uid text primary key);
create table if not exists noah_private.order_access(id text primary key, token_hash text not null);
create or replace function public.noah_uid() returns text language sql stable security invoker set search_path='' as $$
 select case when auth.jwt()->>'iss'='https://securetoken.google.com/noahpets' and auth.jwt()->>'aud'='noahpets'
 then nullif(auth.jwt()->>'sub','') end
$$;
create or replace function public.noah_admin() returns boolean language sql stable security definer set search_path='' as $$
 select public.noah_uid() is not null and (coalesce(auth.jwt()->>'admin'='true',false) or exists(select 1 from noah_private.admins where uid=public.noah_uid()))
$$;
create table if not exists public.noah_records(
 collection text not null, id text not null check(length(id)>0),
 data jsonb not null check(jsonb_typeof(data)='object' and not(data ?| array['accessTokenHash','_writeIdToken'])),
 primary key(collection,id)
);
alter table public.noah_records enable row level security;
revoke all on public.noah_records from public,anon,authenticated;
grant select on public.noah_records to authenticated;
drop policy if exists noah_read on public.noah_records;
create policy noah_read on public.noah_records for select to authenticated using(public.noah_admin() or (
 public.noah_uid() is not null and case
 when collection in ('orders','payments','orderItems') then data->>'customerId'=public.noah_uid()
 when collection in ('users','customers','cart','wishlist') then id=public.noah_uid()
 when collection='addresses' then data->>'userId'=public.noah_uid() else false end
));
create index if not exists noah_customer_orders on public.noah_records((data->>'customerId'),(data->>'createdAt') desc,id) where collection='orders';
create index if not exists noah_updated on public.noah_records(collection,(data->>'updatedAt') desc,id);
create index if not exists noah_created on public.noah_records(collection,(data->>'createdAt') desc,id);
create unique index if not exists noah_rzp_order on public.noah_records((data->>'razorpayOrderId')) where collection='orders' and nullif(data->>'razorpayOrderId','') is not null;
create unique index if not exists noah_rzp_payment on public.noah_records((data->>'razorpayPaymentId')) where collection='payments' and nullif(data->>'razorpayPaymentId','') is not null;
create index if not exists noah_coupon_code on public.noah_records((data->>'code')) where collection='coupons';
create table if not exists public.noah_changes(collection text primary key, revision bigint not null default 1);
alter table public.noah_changes enable row level security;
revoke all on public.noah_changes from public,anon,authenticated;
grant select on public.noah_changes to anon,authenticated;
drop policy if exists noah_change_read on public.noah_changes;
create policy noah_change_read on public.noah_changes for select using(collection='storefront' or collection='orders/'||public.noah_uid() or public.noah_admin());
create or replace function noah_private.changed() returns trigger language plpgsql security definer set search_path='' as $$
declare name text:=coalesce(new.collection,old.collection);
begin
 if name='orders' and nullif(coalesce(new.data,old.data)->>'customerId','') is not null then
  insert into public.noah_changes(collection) values('orders/'||(coalesce(new.data,old.data)->>'customerId'))
  on conflict(collection) do update set revision=public.noah_changes.revision+1;
 end if;
 if name in ('orders','adminNotifications','payments') then null;
 elsif name in ('products','categories','brands','coupons','reviews','banners','blogPosts','homepageSections','storeSettings','seoSettings','shippingSettings','taxSettings') then name:='storefront';
 else return null; end if;
 insert into public.noah_changes(collection) values(name) on conflict(collection) do update set revision=public.noah_changes.revision+1;
 return null;
end $$;
create or replace trigger noah_changed after insert or update or delete on public.noah_records for each row execute function noah_private.changed();
do $$ begin
 if exists(select 1 from pg_publication where pubname='supabase_realtime') and not exists(select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='noah_changes') then alter publication supabase_realtime add table public.noah_changes; end if;
end $$;
create or replace function noah_private.merge_fields(previous jsonb,incoming jsonb) returns jsonb language sql immutable strict set search_path='' as $$
 select case when jsonb_typeof(previous)='object' and jsonb_typeof(incoming)='object' and incoming<>'{}'::jsonb then
  previous || (select jsonb_object_agg(k,case when previous ? k then noah_private.merge_fields(previous->k,v) else v end) from jsonb_each(incoming) as e(k,v))
 else incoming end
$$;
create or replace function public.noah_write(kind text, key text, changes jsonb, operation text) returns void language plpgsql security definer set search_path='' as $$
declare uid text:=public.noah_uid(); affected integer;
begin
 if uid is null or key is null or key='' or changes is null or jsonb_typeof(changes)<>'object' or changes ?| array['accessTokenHash','_writeIdToken'] then raise insufficient_privilege; end if;
 if kind='orders' and operation='patch' then
  if public.noah_admin() and changes-array['status','timeline','pets','updatedAt','cancelledAt']='{}'::jsonb then
   update public.noah_records set data=data||changes where collection=kind and id=key;
  elsif changes-array['status','cancelledAt']='{}'::jsonb and changes->>'status'='Cancelled' then
   update public.noah_records set data=data||changes where collection=kind and id=key and data->>'customerId'=uid and data->>'status' in ('Pending','Confirmed');
  else raise insufficient_privilege; end if;
 elsif public.noah_admin() and kind in ('products','categories','brands','coupons','reviews','banners','blogPosts','homepageSections','storeSettings','seoSettings','shippingSettings','taxSettings','adminNotifications','subcategories','productVariants') then
  if operation='delete' then delete from public.noah_records where collection=kind and id=key;
  elsif operation='patch' then update public.noah_records set data=data||changes where collection=kind and id=key;
  elsif operation='upsert' then insert into public.noah_records as r values(kind,key,changes) on conflict(collection,id) do update set data=case when excluded.data='{}'::jsonb then r.data else noah_private.merge_fields(r.data,excluded.data) end;
  else raise insufficient_privilege; end if;
 else raise insufficient_privilege; end if;
 get diagnostics affected=row_count;
 if affected=0 then raise exception 'Record unavailable'; end if;
end $$;
revoke all on function public.noah_write(text,text,jsonb,text) from public,anon;
grant execute on function public.noah_write(text,text,jsonb,text) to authenticated;

-- Only documented storefront fields can cross this view.
create or replace view public.noah_storefront with (security_barrier=true) as
select collection,id,(select coalesce(jsonb_object_agg(k,v),'{}') from jsonb_each(data) e(k,v) where k=any(case collection
 when 'products' then array['sales','reviews','rating','badge','image','relatedIds','frequentlyBoughtWith','age','subcategorySlug','active','ageGroup','benefits','bestseller','brand','canonicalUrl','category','categoryId','categorySlug','color','createdAt','deliveryAvailable','description','dimensions','discount','featured','flavor','id','images','ingredients','lowStockThreshold','material','minOrderQty','mrp','name','newArrival','ogDescription','ogTitle','petType','price','seoDescription','seoKeywords','seoTitle','shippingWeight','shortDescription','size','sku','slug','socialImage','status','stock','subcategory','tax','updatedAt','usageInstructions','variants','video','weight']
 when 'categories' then array['description','featured','id','image','name','parentId','petType','productCount','slug','status','updatedAt']
 when 'brands' then array['active','createdAt','id','image','logo','name','slug','sortOrder','status','updatedAt']
 when 'coupons' then array['active','applicability','categoryIds','categoryNames','categorySlugs','code','endDate','id','maxDiscount','minOrder','productIds','startDate','status','type','updatedAt','usageLimit','used','value']
 when 'reviews' then array['avatar','petType','petName','name','createdAt','customer','date','id','product','productId','rating','review','status','updatedAt']
 when 'banners' then array['active','backgroundStyle','ctaLabel','ctaLink','endDate','id','image','position','startDate','status','subtitle','title','updatedAt']
 when 'blogPosts' then array['author','category','content','createdAt','excerpt','featuredImage','id','publishedAt','seo','seoDescription','seoKeywords','seoTitle','slug','status','tags','title','updatedAt']
 when 'homepageSections' then case when data->>'enabled'='false' then array['enabled','key','sortOrder'] else array['config','enabled','key','sortOrder','title','updatedAt'] end
 when 'storeSettings' then array['address','currency','deliveryFee','email','enableReviews','enableWishlist','facebook','freeDeliveryThreshold','instagram','logo','minimumOrderAmount','phone','showOutOfStock','storeName','taxPercent','updatedAt','whatsapp','catalogChanges','catalogVersion']
 when 'seoSettings' then array['analyticsId','defaults','googleVerification','homepage','locationSeo','social']
 when 'shippingSettings' then array['codAvailable','codFee','codMaxOrderValue','country','currency','expressEtaDays','expressShippingFee','freeShippingMinOrder','primaryState','priorityCities','remoteAreaSurcharge','serviceableStates','standardEtaDays','standardShippingFee','updatedAt','weightBased']
 when 'taxSettings' then array['cgstSgstSplit','country','defaultRate','invoiceLabel','pricesIncludeTax','rates','taxName','updatedAt']
 else array[]::text[] end)) as data from public.noah_records where case
 when collection in ('brands','banners') then data->>'active'='true'
 when collection='products' then coalesce(data->>'active','true')='true' and data->>'status' in ('Active','Out of Stock')
 when collection='categories' then data->>'status'='Active'
 when collection='blogPosts' then data->>'status'='Published'
 when collection='reviews' then data->>'status'='Approved'
 when collection='coupons' then data->>'active'='true' and data->>'status'='Active'
 when collection='homepageSections' then true
 else collection in ('storeSettings','seoSettings','shippingSettings','taxSettings') end;
revoke all on public.noah_storefront from public,anon,authenticated;
grant select on public.noah_storefront to anon,authenticated;
-- The initial catalogue and content providers share one public request and cache entry.
create or replace function public.noah_storefront_snapshot() returns jsonb language sql stable security invoker set search_path='' as $$
 select coalesce(jsonb_object_agg(collection, records),'{}') || jsonb_build_object('revision',(select revision from public.noah_changes where collection='storefront')) from (
   select collection,jsonb_agg((case
     when collection='products' then (select coalesce(jsonb_object_agg(k,v),'{}') from jsonb_each(data) e(k,v)
       where v not in ('null'::jsonb,'""'::jsonb) and k<>all(array['barcode','material','minOrderQty','dimensions','usageInstructions','ingredients','video','benefits','lowStockThreshold']))
     when collection='blogPosts' then data-'content'
     else data end)||jsonb_build_object('id',id) order by id) as records
   from public.noah_storefront
   where collection not in ('storeSettings','shippingSettings','seoSettings','taxSettings') or id='default'
   group by collection
 ) as groups
$$;
revoke all on function public.noah_storefront_snapshot() from public;
grant execute on function public.noah_storefront_snapshot() to anon, authenticated;
create or replace function public.noah_adjust_stock(product_id text,delta integer) returns jsonb language plpgsql security definer set search_path='' as $$
declare product jsonb; qty integer; state text; patch jsonb;
begin
 if public.noah_admin() is not true or delta is null then raise insufficient_privilege; end if;
 select data into strict product from public.noah_records where collection='products' and id=product_id for update;
 qty:=greatest(0,coalesce((product->>'stock')::integer,0)+delta);
 state:=product->>'status';
 if qty=0 and state='Active' then state:='Out of Stock';
 elsif qty>0 and state='Out of Stock' then state:='Active'; end if;
 patch:=jsonb_build_object('stock',qty,'status',state,'updatedAt',clock_timestamp());
 update public.noah_records set data=data||patch where collection='products' and id=product_id;
 return patch;
end $$;
revoke all on function public.noah_adjust_stock(text,integer) from public,anon;
grant execute on function public.noah_adjust_stock(text,integer) to authenticated;
create table if not exists noah_private.checkout_requests(
 token_hash text primary key, fingerprint text not null, order_id text unique not null
);
alter table public.noah_records add column if not exists parent_collection text generated always as (
 case when collection='payments' then 'orders' end
) stored;
alter table public.noah_records add column if not exists parent_id text generated always as (
 case when collection='payments' then data->>'internalOrderId' end
) stored;
do $$ begin
 if not exists(select from pg_constraint where conrelid='public.noah_records'::regclass and conname='noah_payment_order_fk') then
  alter table public.noah_records add constraint noah_payment_order_fk foreign key(parent_collection,parent_id)
   references public.noah_records(collection,id) match full deferrable initially deferred;
  alter table public.noah_records add constraint noah_payment_amount check(collection<>'payments' or
   (data ?& array['amount','amountPaise'] and jsonb_typeof(data->'amount')='number'
    and jsonb_typeof(data->'amountPaise')='number' and (data->>'amount')::numeric>=0
    and (data->>'amount')::numeric*100=(data->>'amountPaise')::bigint));
 end if;
end $$;
create index if not exists noah_parent_order on public.noah_records(parent_collection,parent_id) where parent_id is not null;
create table if not exists noah_private.stock_holds (
 order_id text not null, product_id text not null, variant_key text not null,
 quantity integer not null check(quantity>0), expires_at timestamptz not null,
 primary key(order_id,product_id,variant_key)
);
create index if not exists noah_active_holds on noah_private.stock_holds(product_id,expires_at);
create table if not exists noah_private.gateway_requests (
 order_id text primary key, receipt text unique not null, created_at timestamptz not null default now()
);
create or replace function public.noah_store_metadata() returns jsonb language sql stable security invoker set search_path='' as $$
 select coalesce(jsonb_object_agg(collection,rows),'{}') || jsonb_build_object('revision',(select revision from public.noah_changes where collection='storefront'))
 from (select collection,jsonb_agg((case when collection='blogPosts' then data-'content' else data end)||jsonb_build_object('id',id) order by id) as rows
 from public.noah_storefront where collection<>'products' and (collection not in ('storeSettings','shippingSettings','seoSettings','taxSettings') or id='default')
 group by collection) groups
$$;
create or replace function noah_private.pet_label(label text) returns text language sql immutable set search_path='' as $$
 select case lower(trim(coalesce(label,''))) when '' then 'dogs' when 'dog' then 'dogs' when 'cat' then 'cats'
 when 'bird' then 'birds' when 'rabbits' then 'small pets' when 'rabbit' then 'small pets' when 'small pet' then 'small pets'
 when 'reptile' then 'reptiles' when 'primates' then 'primate' else lower(trim(label)) end
$$;
create or replace function public.noah_products(pet text,category text,term text,sort_by text,page_size integer,page_start integer)
returns jsonb language sql stable security definer set search_path='' as $$
 with categories as materialized (
   select id,data->>'slug' slug,lower(data->>'name') name from public.noah_storefront where collection='categories'
 ), filtered as materialized (
   select p.id,p.data from public.noah_storefront p where p.collection='products'
   and (pet='' or noah_private.pet_label(p.data->>'petType')=noah_private.pet_label(pet))
   and (category='' or category=(select c.slug from categories c where c.id=p.data->>'categoryId' or
      c.name in (lower(p.data->>'category'),lower(p.data->>'subcategory')) or
      c.slug in (p.data->>'categorySlug',p.data->>'subcategorySlug')
      order by case when c.id=p.data->>'categoryId' then 0 when c.name=lower(p.data->>'category') or c.slug=p.data->>'categorySlug' then 1 else 2 end,c.id limit 1)
      or (not exists(select from categories c where c.slug=category) and category in (p.data->>'categorySlug',p.data->>'subcategorySlug')))
   and (term='' or exists(select from unnest(array[p.data->>'name',p.data->>'brand',p.data->>'category',p.data->>'subcategory',
      noah_private.pet_label(p.data->>'petType'),p.data->>'sku',p.data->>'description',p.data->>'shortDescription',p.data->>'seoKeywords']) f
      where strpos(lower(f),lower(left(term,256)))>0))
 ), page as (
   select id,data from filtered order by
    case when sort_by='price-low' then (data->>'price')::numeric end,
    case when sort_by='price-high' then (data->>'price')::numeric end desc,
    case when sort_by='rating' then coalesce((data->>'rating')::numeric,4.5) end desc,
    case when sort_by='popular' then coalesce((data->>'reviews')::numeric,(data->>'sales')::numeric,0) end desc,id
   limit greatest(1,least(24,page_size)) offset greatest(0,page_start)
 )
 select jsonb_build_object('total',(select count(*) from filtered),'rows',coalesce((select jsonb_agg(data||jsonb_build_object('id',id)) from page),'[]'::jsonb))
$$;
revoke all on function public.noah_products(text,text,text,text,integer,integer),public.noah_store_metadata() from public;
grant execute on function public.noah_products(text,text,text,text,integer,integer),public.noah_store_metadata() to anon,authenticated;
-- Runtime login credentials are provisioned separately from schema ownership.
do $$ begin
 if not exists(select from pg_roles where rolname='noah_api') then create role noah_api nologin; end if;
end $$;
grant usage on schema public,noah_private to noah_api;
grant select,insert,update on public.noah_records to noah_api;
drop policy if exists noah_server_read on public.noah_records;
create policy noah_server_read on public.noah_records for select to noah_api using(true);
drop policy if exists noah_server_insert on public.noah_records;
create policy noah_server_insert on public.noah_records for insert to noah_api with check(collection in ('orders','payments','adminNotifications'));
drop policy if exists noah_server_update on public.noah_records;
create policy noah_server_update on public.noah_records for update to noah_api using(collection in ('orders','products')) with check(collection in ('orders','products'));
grant select on noah_private.admins to noah_api;
grant select,insert on noah_private.order_access,noah_private.checkout_requests,noah_private.gateway_requests to noah_api;
grant select,insert,update,delete on noah_private.stock_holds to noah_api;
