package com.queryeer.plugin.jdbc.postgres;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertSame;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.sql.Connection;
import java.sql.SQLException;
import java.sql.Statement;

import org.junit.jupiter.api.Test;
import org.mockito.InOrder;

import com.queryeer.backend.queryengine.jdbc.execute.JdbcStatementScope;

/** The parts of streaming that need no server; PostgresContainerTest runs them against one. */
class PostgresStatementScopeTest
{
    @Test
    void queriesAreTheStatementsThatStream()
    {
        assertTrue(PostgresDialect.returnsRows("SELECT 1"));
        assertTrue(PostgresDialect.returnsRows("  select * from t"));
        assertTrue(PostgresDialect.returnsRows("WITH x AS (SELECT 1) SELECT * FROM x"));
        assertTrue(PostgresDialect.returnsRows("TABLE orders"));
        assertTrue(PostgresDialect.returnsRows("VALUES (1), (2)"));
        assertTrue(PostgresDialect.returnsRows("((SELECT 1))"));
        assertTrue(PostgresDialect.returnsRows("-- the orders\nSELECT * FROM orders"));
        assertTrue(PostgresDialect.returnsRows("/* outer /* nested */ still a comment */ SELECT 1"));

        assertFalse(PostgresDialect.returnsRows("VACUUM orders"));
        assertFalse(PostgresDialect.returnsRows("CREATE INDEX CONCURRENTLY i ON t (c)"));
        assertFalse(PostgresDialect.returnsRows("INSERT INTO t SELECT 1"));
        assertFalse(PostgresDialect.returnsRows("BEGIN"));
        assertFalse(PostgresDialect.returnsRows("SELECTED")); // a word, not the keyword
        assertFalse(PostgresDialect.returnsRows("-- SELECT"));
        assertFalse(PostgresDialect.returnsRows(""));
        assertFalse(PostgresDialect.returnsRows(null));
    }

    @Test
    void leavesAConnectionWhoseTransactionStateItCantReadAlone() throws SQLException
    {
        // Not pgJDBC's connection: the state can't be read, so a user's open transaction can't be ruled out
        Connection connection = mock(Connection.class);
        when(connection.getAutoCommit()).thenReturn(true);

        assertNull(PostgresDialect.transactionIdle(connection));
        assertSame(JdbcStatementScope.NONE, new PostgresDialect().beginStatement(connection, mock(Statement.class), "SELECT 1"));
        verify(connection, never()).setAutoCommit(false);
    }

    @Test
    void commitsThenTurnsAutocommitOn() throws SQLException
    {
        Connection connection = mock(Connection.class);

        PostgresDialect.endStreamingTransaction(connection, true);

        InOrder order = inOrder(connection);
        order.verify(connection)
                .commit();
        order.verify(connection)
                .setAutoCommit(true);
        verify(connection, never()).rollback();
    }

    @Test
    void rollsBackBeforeTurningAutocommitOnWhichWouldCommit() throws SQLException
    {
        Connection connection = mock(Connection.class);

        PostgresDialect.endStreamingTransaction(connection, false);

        InOrder order = inOrder(connection);
        order.verify(connection)
                .rollback();
        order.verify(connection)
                .setAutoCommit(true);
        verify(connection, never()).commit();
    }

    @Test
    void turnsAutocommitOnEvenWhenTheCommitFails() throws SQLException
    {
        Connection connection = mock(Connection.class);
        SQLException commitFailure = new SQLException("commit failed");
        doThrow(commitFailure).when(connection)
                .commit();

        SQLException thrown = assertThrows(SQLException.class, () -> PostgresDialect.endStreamingTransaction(connection, true));

        assertSame(commitFailure, thrown);
        InOrder order = inOrder(connection);
        order.verify(connection)
                .rollback();
        order.verify(connection)
                .setAutoCommit(true);
    }

    @Test
    void reportsTheRollbackFailureWithTheAutocommitOneSuppressed() throws SQLException
    {
        Connection connection = mock(Connection.class);
        SQLException rollbackFailure = new SQLException("connection lost");
        SQLException autocommitFailure = new SQLException("still lost");
        doThrow(rollbackFailure).when(connection)
                .rollback();
        doThrow(autocommitFailure).when(connection)
                .setAutoCommit(true);

        SQLException thrown = assertThrows(SQLException.class, () -> PostgresDialect.endStreamingTransaction(connection, false));

        assertSame(rollbackFailure, thrown);
        assertSame(autocommitFailure, thrown.getSuppressed()[0]);
    }
}
