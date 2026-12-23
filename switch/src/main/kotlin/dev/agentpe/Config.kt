package dev.agentpe

import java.nio.file.Path

/** Settings from environment variables. The defaults suit a local sandbox only. */
data class Config(
    val port: Int,
    val databaseUrl: String,
    val databaseUser: String,
    val databasePassword: String,
    val rulesDir: Path,
    val adminToken: String,
    val demoAgentToken: String,
    val grocerApiKey: String,
    val grocerWebhookSecret: String,
    val grocerWebhookUrl: String?,
) {
    companion object {
        fun fromEnv(env: Map<String, String> = System.getenv()) = Config(
            port = env["PORT"]?.toInt() ?: 8080,
            databaseUrl = env["DATABASE_URL"] ?: "jdbc:postgresql://localhost:5432/agentpe",
            databaseUser = env["DATABASE_USER"] ?: "agentpe",
            databasePassword = env["DATABASE_PASSWORD"] ?: "agentpe",
            rulesDir = Path.of(env["RULES_DIR"] ?: "../rules"),
            adminToken = env["SIM_ADMIN_TOKEN"] ?: DEV_ADMIN_TOKEN,
            demoAgentToken = env["DEMO_AGENT_TOKEN"] ?: "agent_sandbox_asha",
            grocerApiKey = env["DEMO_GROCER_API_KEY"] ?: "mk_sandbox_demo_grocer",
            grocerWebhookSecret = env["DEMO_GROCER_WEBHOOK_SECRET"] ?: "whsec_sandbox_demo_grocer",
            grocerWebhookUrl = env["DEMO_GROCER_WEBHOOK_URL"],
        )

        const val DEV_ADMIN_TOKEN = "sandbox-admin"
    }
}
