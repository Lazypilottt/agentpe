package dev.agentpe

import io.kotest.core.spec.style.FunSpec
import io.kotest.matchers.collections.shouldBeEmpty
import java.nio.file.Files
import java.nio.file.Path
import kotlin.io.path.extension
import kotlin.io.path.readText

/** Every rule must be named in the code that enforces it and in the name of a test. */
class RuleCoverageTest : FunSpec({
    fun source(dir: String): String = Files.walk(Path.of(dir)).use { files ->
        files.filter { it.extension == "kt" }.toList().joinToString("\n") { it.readText() }
    }
    // The experimental registry is not built yet.
    val ids = testRules.rules.values.filterNot { it.experimental }.map { it.id }

    test("every rule is cited in the switch") {
        val code = source("src/main/kotlin")
        // Circle caps are looked up by profile type, as circle.full.$cap or circle.software.$cap.
        val built = listOf("full", "software").flatMap { type -> listOf("per_txn_cap", "monthly_cap").map { "circle.$type.$it" } }
        ids.filterNot { "$it\"" in code || "$it)" in code || "$it:" in code || Regex("// ${Regex.escape(it)}\\b") in code || it in built }.shouldBeEmpty()
    }

    test("every rule has a test named after it") {
        val names = Regex("""test\("([^"]+)"\)""").findAll(source("src/test/kotlin")).joinToString("\n") { it.groupValues[1] }
        ids.filterNot { Regex("""(^|[ ,(])${Regex.escape(it)}(?![\w.])""", RegexOption.MULTILINE) in names }.shouldBeEmpty()
    }
})
