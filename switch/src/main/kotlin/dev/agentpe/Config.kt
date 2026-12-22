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
) {
    companion object {
        fun fromEnv(env: Map<String, String> = System.getenv()) = Config(
            port = env["PORT"]?.toInt() ?: 8080,
            databaseUrl = env["DATABASE_URL"] ?: "jdbc:postgresql://localhost:5432/agentpe",
            databaseUser = env["DATABASE_USER"] ?: "agentpe",
            databasePassword = env["DATABASE_PASSWORD"] ?: "agentpe",
            rulesDir = Path.of(env["RULES_DIR"] ?: "../rules"),
            adminToken = env["SIM_ADMIN_TOKEN"] ?: DEV_ADMIN_TOKEN,
        )

        const val DEV_ADMIN_TOKEN = "sandbox-admin"
    }
}
