import m from "@/components/shell/management.module.css";
import s from "@/components/usage/usage.module.css";
import { Frame } from "@/components/shell/frame";
import { redirect } from "next/navigation";
import { isLocal } from "@/lib/local";
import { pagePerson } from "@/lib/page-person";
import { PeopleManager } from "./people-manager";

export const dynamic = "force-dynamic";

export default async function People() {
  const person = await pagePerson();
  if (!person) redirect("/login");
  if (person.role !== "admin" || isLocal()) redirect("/");
  return (
    <>
      <Frame back />
      <main className={"frame " + m.page}>
        <header>
          <h1 className="page-heading">People</h1>
          <p className={m.lead}>Manage who can sign in, upload usage and view accounts.</p>
        </header>
        <aside className={m.notice}>
          <p><strong>Own data only</strong> shows each person their own activity and hides other people’s names, computers and accounts.</p>
          <p className={s.muted}>New keys appear once. Share each key privately with its owner. The dashboard keeps a hash.</p>
        </aside>
        <PeopleManager me={person.id} />
      </main>
    </>
  );
}
