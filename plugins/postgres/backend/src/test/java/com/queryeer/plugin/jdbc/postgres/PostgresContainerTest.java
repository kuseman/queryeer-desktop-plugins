package com.queryeer.plugin.jdbc.postgres;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.Consumer;

import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.testcontainers.DockerClientFactory;
import org.testcontainers.postgresql.PostgreSQLContainer;

import com.queryeer.backend.contract.query.QueryExecuteOptions;
import com.queryeer.backend.queryengine.jdbc.execute.AbstractJdbcQueryExecutor.JdbcQueryExecutionException;
import com.queryeer.backend.queryengine.jdbc.execute.JdbcQueryEventListener;
import com.queryeer.backend.queryengine.jdbc.execute.JdbcQueryRequest;
import com.queryeer.backend.queryengine.jdbc.execute.JdbcResultColumn;

/** Streaming (#11) and plan-run error positions against a real server. Skipped when Docker is not available. */
class PostgresContainerTest
{
    private static final PostgreSQLContainer POSTGRES = new PostgreSQLContainer("postgres:17-alpine");
    private static final PostgresDialect DIALECT = new PostgresDialect();

    @BeforeAll
    static void startServer() throws SQLException
    {
        assumeTrue(DockerClientFactory.instance()
                .isDockerAvailable(), "Docker is not available");
        POSTGRES.start();
        try (Connection connection = connect(); Statement statement = connection.createStatement())
        {
            statement.execute("create table marks (id int)");
        }
    }

    @AfterAll
    static void stopServer()
    {
        POSTGRES.stop();
    }

    @BeforeEach
    void clearMarks() throws SQLException
    {
        try (Connection connection = connect(); Statement statement = connection.createStatement())
        {
            statement.execute("truncate marks");
        }
    }

    @Test
    void aLargeResultStreamsInBatchesAndTheSessionIsLeftInAutocommit() throws SQLException
    {
        try (Connection session = connect(); Connection observer = connect())
        {
            int pid = backendPid(session);
            List<String> stateWhileReading = new ArrayList<>();
            AtomicLong rows = new AtomicLong();

            run(session, "SELECT g FROM generate_series(1, 2000000) g", batch ->
            {
                if (stateWhileReading.isEmpty())
                {
                    try
                    {
                        stateWhileReading.add(state(observer, pid));
                    }
                    catch (SQLException e)
                    {
                        throw new IllegalStateException(e);
                    }
                }
                rows.addAndGet(batch.size());
            });

            // Read whole, the query would be over before the first row reached Queryeer; streamed, it waits for the next fetch
            assertEquals(List.of("idle in transaction"), stateWhileReading);
            assertEquals(2_000_000L, rows.get());
            assertTrue(session.getAutoCommit());
            assertEquals("idle", state(observer, pid));
        }
    }

    @Test
    void aCancelledQueryRollsBackAndLeavesAutocommitOn() throws SQLException
    {
        try (Connection session = connect(); Connection observer = connect())
        {
            int pid = backendPid(session);
            PostgresQueryExecutor executor = new PostgresQueryExecutor();
            String executionId = UUID.randomUUID()
                    .toString();
            String sql = "WITH ins AS (INSERT INTO marks SELECT 1 RETURNING id) SELECT g FROM ins, generate_series(1, 2000000) g";

            assertThrows(RuntimeException.class, () -> executor.execute(request(executionId, session, sql), listener(_ -> executor.cancel(executionId))));

            assertTrue(session.getAutoCommit());
            assertEquals("idle", state(observer, pid));
            assertEquals(0, count(observer, "marks"));
        }
    }

    @Test
    void aFailedQueryRollsBackAndLeavesAutocommitOn() throws SQLException
    {
        try (Connection session = connect(); Connection observer = connect())
        {
            String sql = "WITH ins AS (INSERT INTO marks SELECT 1 RETURNING id) SELECT 1 / (g - 3000) FROM ins, generate_series(1, 5000) g";

            assertThrows(JdbcQueryExecutionException.class, () -> run(session, sql, _ ->
            {
            }));

            assertTrue(session.getAutoCommit());
            assertEquals(0, count(observer, "marks"));
            // The session still runs queries
            run(session, "SELECT 1", _ ->
            {
            });
        }
    }

    @Test
    void aSucceededQueryCommitsWhatItWrote() throws SQLException
    {
        try (Connection session = connect(); Connection observer = connect())
        {
            run(session, "WITH ins AS (INSERT INTO marks SELECT 1 RETURNING id) SELECT * FROM ins", _ ->
            {
            });

            assertTrue(session.getAutoCommit());
            assertEquals(1, count(observer, "marks"));
        }
    }

    @Test
    void aTransactionTheUserOpenedIsNotCommitted() throws SQLException
    {
        try (Connection session = connect(); Connection observer = connect())
        {
            int pid = backendPid(session);

            run(session, "BEGIN; INSERT INTO marks VALUES (2); SELECT * FROM marks", _ ->
            {
            });

            assertEquals("idle in transaction", state(observer, pid));
            assertEquals(0, count(observer, "marks"));
            run(session, "ROLLBACK", _ ->
            {
            });
            assertEquals(0, count(observer, "marks"));
        }
    }

    @Test
    void otherStatementsRunOutsideATransaction() throws SQLException
    {
        try (Connection session = connect())
        {
            // Fails in a transaction block
            run(session, "VACUUM marks", _ ->
            {
            });
            assertTrue(session.getAutoCommit());
        }
    }

    @Test
    void aPlanRunErrorPointsAtItsPlaceInTheFile() throws SQLException
    {
        try (Connection session = connect())
        {
            String sql = "SELECT 1;\n  SELECT * FROM nosuch";
            QueryExecuteOptions options = new QueryExecuteOptions(null, null, "plan.estimated", List.of(), Map.of());
            JdbcQueryRequest request = new JdbcQueryRequest(UUID.randomUUID()
                    .toString(), "file", sql, "connection", Map.of(), session, null, DIALECT, options);

            JdbcQueryExecutionException error = assertThrows(JdbcQueryExecutionException.class, () -> new PostgresQueryExecutor().executeWithPlan(request, listener(_ ->
            {
            })));

            Number position = (Number) DIALECT.extractErrorDetails(error)
                    .get("position");
            // Queryeer adds the statement offset to the position: together they are "nosuch"'s 1-based place in the file
            assertEquals(sql.indexOf("nosuch") + 1, error.statementOffset() + position.intValue());
        }
    }

    private static void run(Connection session, String sql, Consumer<List<List<Object>>> onRows)
    {
        new PostgresQueryExecutor().execute(request(UUID.randomUUID()
                .toString(), session, sql), listener(onRows));
    }

    private static JdbcQueryRequest request(String executionId, Connection session, String sql)
    {
        return new JdbcQueryRequest(executionId, "file", sql, "connection", Map.of(), session, null, DIALECT, null);
    }

    private static JdbcQueryEventListener listener(Consumer<List<List<Object>>> onRows)
    {
        return new JdbcQueryEventListener()
        {
            @Override
            public void onResultSetStart(List<JdbcResultColumn> columns)
            {
            }

            @Override
            public void onRows(List<List<Object>> rows)
            {
                onRows.accept(rows);
            }
        };
    }

    private static Connection connect() throws SQLException
    {
        return DriverManager.getConnection(POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword());
    }

    private static int backendPid(Connection connection) throws SQLException
    {
        try (Statement statement = connection.createStatement(); ResultSet rs = statement.executeQuery("SELECT pg_backend_pid()"))
        {
            rs.next();
            return rs.getInt(1);
        }
    }

    private static String state(Connection observer, int pid) throws SQLException
    {
        try (Statement statement = observer.createStatement(); ResultSet rs = statement.executeQuery("SELECT state FROM pg_stat_activity WHERE pid = " + pid))
        {
            rs.next();
            return rs.getString(1);
        }
    }

    private static int count(Connection observer, String table) throws SQLException
    {
        try (Statement statement = observer.createStatement(); ResultSet rs = statement.executeQuery("SELECT count(*) FROM " + table))
        {
            rs.next();
            return rs.getInt(1);
        }
    }
}
