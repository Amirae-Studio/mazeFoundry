


SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;


COMMENT ON SCHEMA "public" IS 'standard public schema';



CREATE EXTENSION IF NOT EXISTS "pg_stat_statements" WITH SCHEMA "extensions";






CREATE EXTENSION IF NOT EXISTS "pgcrypto" WITH SCHEMA "extensions";






CREATE EXTENSION IF NOT EXISTS "supabase_vault" WITH SCHEMA "vault";






CREATE EXTENSION IF NOT EXISTS "uuid-ossp" WITH SCHEMA "extensions";






CREATE OR REPLACE FUNCTION "public"."bump_likes"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
begin
  if tg_op = 'INSERT' then
    update mazes set likes_count = likes_count + 1 where id = new.maze_id;
    return new;
  else
    update mazes set likes_count = greatest(likes_count - 1, 0) where id = old.maze_id;
    return old;
  end if;
end;
$$;


ALTER FUNCTION "public"."bump_likes"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."handle_new_user"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
begin
  insert into public.profiles (id, display_name, avatar_url)
  values (
    new.id,
    coalesce(new.raw_user_meta_data ->> 'full_name', split_part(new.email, '@', 1)),
    new.raw_user_meta_data ->> 'avatar_url'
  )
  on conflict (id) do nothing;
  return new;
end;
$$;


ALTER FUNCTION "public"."handle_new_user"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."redeem_access_code"("p_code" "text") RETURNS "text"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
declare
  v_code access_codes%rowtype;
begin
  if auth.uid() is null then
    return 'not_signed_in';
  end if;

  if exists (select 1 from redemptions where user_id = auth.uid()) then
    return 'already_unlocked';
  end if;

  select * into v_code
  from access_codes
  where code = upper(trim(p_code))
  for update;

  if not found then
    return 'invalid';
  end if;

  if v_code.uses >= v_code.max_uses then
    return 'exhausted';
  end if;

  insert into redemptions (user_id, code) values (auth.uid(), v_code.code);
  update access_codes set uses = uses + 1 where code = v_code.code;
  return 'ok';
end;
$$;


ALTER FUNCTION "public"."redeem_access_code"("p_code" "text") OWNER TO "postgres";

SET default_tablespace = '';

SET default_table_access_method = "heap";


CREATE TABLE IF NOT EXISTS "public"."access_codes" (
    "code" "text" NOT NULL,
    "note" "text",
    "max_uses" integer DEFAULT 1 NOT NULL,
    "uses" integer DEFAULT 0 NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."access_codes" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."maze_likes" (
    "user_id" "uuid" NOT NULL,
    "maze_id" "uuid" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."maze_likes" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."mazes" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "owner" "uuid" NOT NULL,
    "title" "text" DEFAULT 'Untitled maze'::"text" NOT NULL,
    "data" "jsonb" NOT NULL,
    "thumbnail" "text",
    "is_public" boolean DEFAULT false NOT NULL,
    "likes_count" integer DEFAULT 0 NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."mazes" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."profiles" (
    "id" "uuid" NOT NULL,
    "display_name" "text",
    "avatar_url" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."profiles" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."redemptions" (
    "user_id" "uuid" NOT NULL,
    "code" "text" NOT NULL,
    "redeemed_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."redemptions" OWNER TO "postgres";


ALTER TABLE ONLY "public"."access_codes"
    ADD CONSTRAINT "access_codes_pkey" PRIMARY KEY ("code");



ALTER TABLE ONLY "public"."maze_likes"
    ADD CONSTRAINT "maze_likes_pkey" PRIMARY KEY ("user_id", "maze_id");



ALTER TABLE ONLY "public"."mazes"
    ADD CONSTRAINT "mazes_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."profiles"
    ADD CONSTRAINT "profiles_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."redemptions"
    ADD CONSTRAINT "redemptions_pkey" PRIMARY KEY ("user_id", "code");



CREATE INDEX "mazes_by_owner" ON "public"."mazes" USING "btree" ("owner", "created_at" DESC);



CREATE INDEX "mazes_public_recent" ON "public"."mazes" USING "btree" ("created_at" DESC) WHERE "is_public";



CREATE OR REPLACE TRIGGER "on_maze_like" AFTER INSERT OR DELETE ON "public"."maze_likes" FOR EACH ROW EXECUTE FUNCTION "public"."bump_likes"();



ALTER TABLE ONLY "public"."maze_likes"
    ADD CONSTRAINT "maze_likes_maze_id_fkey" FOREIGN KEY ("maze_id") REFERENCES "public"."mazes"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."maze_likes"
    ADD CONSTRAINT "maze_likes_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."mazes"
    ADD CONSTRAINT "mazes_owner_fkey" FOREIGN KEY ("owner") REFERENCES "public"."profiles"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."profiles"
    ADD CONSTRAINT "profiles_id_fkey" FOREIGN KEY ("id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."redemptions"
    ADD CONSTRAINT "redemptions_code_fkey" FOREIGN KEY ("code") REFERENCES "public"."access_codes"("code");



ALTER TABLE ONLY "public"."redemptions"
    ADD CONSTRAINT "redemptions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE "public"."access_codes" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "delete own mazes" ON "public"."mazes" FOR DELETE USING (("auth"."uid"() = "owner"));



CREATE POLICY "insert own mazes" ON "public"."mazes" FOR INSERT WITH CHECK (("auth"."uid"() = "owner"));



CREATE POLICY "like" ON "public"."maze_likes" FOR INSERT WITH CHECK (("auth"."uid"() = "user_id"));



ALTER TABLE "public"."maze_likes" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."mazes" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."profiles" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "profiles are readable by everyone" ON "public"."profiles" FOR SELECT USING (true);



CREATE POLICY "read own likes" ON "public"."maze_likes" FOR SELECT USING (("auth"."uid"() = "user_id"));



CREATE POLICY "read public or own mazes" ON "public"."mazes" FOR SELECT USING (("is_public" OR ("auth"."uid"() = "owner")));



ALTER TABLE "public"."redemptions" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "unlike" ON "public"."maze_likes" FOR DELETE USING (("auth"."uid"() = "user_id"));



CREATE POLICY "update own mazes" ON "public"."mazes" FOR UPDATE USING (("auth"."uid"() = "owner"));



CREATE POLICY "users read own redemptions" ON "public"."redemptions" FOR SELECT USING (("auth"."uid"() = "user_id"));



CREATE POLICY "users update own profile" ON "public"."profiles" FOR UPDATE USING (("auth"."uid"() = "id"));





ALTER PUBLICATION "supabase_realtime" OWNER TO "postgres";


GRANT USAGE ON SCHEMA "public" TO "postgres";
GRANT USAGE ON SCHEMA "public" TO "anon";
GRANT USAGE ON SCHEMA "public" TO "authenticated";
GRANT USAGE ON SCHEMA "public" TO "service_role";






















































































































































GRANT ALL ON FUNCTION "public"."bump_likes"() TO "anon";
GRANT ALL ON FUNCTION "public"."bump_likes"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."bump_likes"() TO "service_role";



GRANT ALL ON FUNCTION "public"."handle_new_user"() TO "anon";
GRANT ALL ON FUNCTION "public"."handle_new_user"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."handle_new_user"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."redeem_access_code"("p_code" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."redeem_access_code"("p_code" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."redeem_access_code"("p_code" "text") TO "service_role";


















GRANT ALL ON TABLE "public"."access_codes" TO "anon";
GRANT ALL ON TABLE "public"."access_codes" TO "authenticated";
GRANT ALL ON TABLE "public"."access_codes" TO "service_role";



GRANT ALL ON TABLE "public"."maze_likes" TO "anon";
GRANT ALL ON TABLE "public"."maze_likes" TO "authenticated";
GRANT ALL ON TABLE "public"."maze_likes" TO "service_role";



GRANT ALL ON TABLE "public"."mazes" TO "anon";
GRANT ALL ON TABLE "public"."mazes" TO "authenticated";
GRANT ALL ON TABLE "public"."mazes" TO "service_role";



GRANT ALL ON TABLE "public"."profiles" TO "anon";
GRANT ALL ON TABLE "public"."profiles" TO "authenticated";
GRANT ALL ON TABLE "public"."profiles" TO "service_role";



GRANT ALL ON TABLE "public"."redemptions" TO "anon";
GRANT ALL ON TABLE "public"."redemptions" TO "authenticated";
GRANT ALL ON TABLE "public"."redemptions" TO "service_role";









ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "service_role";






ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "service_role";






ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "service_role";































