import { Knex } from "knex";

// Copies of a stack's files taken before Dockge changes them (StackBackup)
export async function up(knex: Knex): Promise<void> {
    await knex.schema.createTable("stack_backup", (table) => {
        table.increments("id");
        table.string("stack_name", 255).notNullable().index();
        table.string("reason", 32).notNullable();
        // mediumtext on MySQL (text there stops at 64 KB); plain text on SQLite
        table.text("compose_yaml", "mediumtext").notNullable();
        // encrypted (agent-crypto); null when the stack had no .env
        table.text("compose_env", "mediumtext").nullable();
        // null when the stack had no override file
        table.text("compose_override_yaml", "mediumtext").nullable();
        table.string("created_at", 50).notNullable();
    });
}

export async function down(knex: Knex): Promise<void> {
    await knex.schema.dropTable("stack_backup");
}
