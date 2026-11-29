package com.queryeer.plugin.jdbc.postgres;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;

import java.util.Map;

import org.junit.jupiter.api.Test;
import org.postgresql.util.PSQLException;
import org.postgresql.util.ServerErrorMessage;

import com.queryeer.backend.queryengine.jdbc.execute.AbstractJdbcQueryExecutor.JdbcQueryExecutionException;

class PostgresDialectErrorDetailsTest
{
    private static PSQLException undefinedTable()
    {
        return new PSQLException(new ServerErrorMessage("SERROR\0C42P01\0Mrelation \"nosuch\" does not exist\0P15\0"));
    }

    @Test
    void aQueryErrorKeepsItsPosition()
    {
        PSQLException error = undefinedTable();

        Map<String, Object> details = new PostgresDialect().extractErrorDetails(new JdbcQueryExecutionException(error.getMessage(), error));

        assertEquals(15, details.get("position"));
        assertEquals("42P01", details.get("sqlState"));
    }

    @Test
    void aPlanRunErrorKeepsAPositionInTheUsersStatementForQueryeerToMapThroughTheStatementOffset()
    {
        PSQLException error = undefinedTable();
        // "EXPLAIN " is 8 characters, so position 15 is inside the user's statement
        PostgresQueryExecutor.PlanStatementException planError = new PostgresQueryExecutor.PlanStatementException(error, 8, true);

        Map<String, Object> details = new PostgresDialect().extractErrorDetails(new JdbcQueryExecutionException(planError.getMessage(), planError, -8));

        assertEquals(15, details.get("position"));
        assertEquals("42P01", details.get("sqlState"));
        assertEquals("42P01", planError.getSQLState());
    }

    @Test
    void aPlanRunErrorInTheExplainPrefixLeavesOutItsPosition()
    {
        PSQLException error = undefinedTable();
        PostgresQueryExecutor.PlanStatementException planError = new PostgresQueryExecutor.PlanStatementException(error, "EXPLAIN (FORMAT JSON) ".length(), true);

        Map<String, Object> details = new PostgresDialect().extractErrorDetails(new JdbcQueryExecutionException(planError.getMessage(), planError, 0));

        assertFalse(details.containsKey("position"));
        assertEquals("42P01", details.get("sqlState"));
    }

    @Test
    void aPlanRunErrorInAStatementThatCouldntBeLocatedLeavesOutItsPosition()
    {
        PSQLException error = undefinedTable();
        PostgresQueryExecutor.PlanStatementException planError = new PostgresQueryExecutor.PlanStatementException(error, 8, false);

        Map<String, Object> details = new PostgresDialect().extractErrorDetails(new JdbcQueryExecutionException(planError.getMessage(), planError, null));

        assertFalse(details.containsKey("position"));
    }
}
