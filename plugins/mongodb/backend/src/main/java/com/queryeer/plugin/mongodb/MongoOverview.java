package com.queryeer.plugin.mongodb;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import org.bson.BsonArray;
import org.bson.BsonBoolean;
import org.bson.BsonDocument;
import org.bson.BsonInt32;
import org.bson.BsonValue;

import com.mongodb.MongoCommandException;
import com.mongodb.client.MongoClient;
import com.mongodb.client.MongoDatabase;

/**
 * The server overview dashboard's data (Queryeer 0.26 {@code core.timeseries}): one {@code serverStatus} per sample, plus {@code replSetGetStatus} on a replica set and {@code currentOp} for the
 * slowest operations. All read-only; they need the {@code clusterMonitor} role, and without it the sample fails with the server's error. Values are the raw totals the server reports: Queryeer
 * turns counters into rates.
 */
final class MongoOverview
{
    static final String ACTION_INFO = "overview.info";
    static final String ACTION_SAMPLE = "overview.sample";
    static final String TABLE_SLOWEST = "slowest";
    /** Rows of the slowest operations table. */
    static final int SLOWEST_LIMIT = 10;
    private static final int COMMAND_MAX_TIME_MS = 5_000;

    private MongoOverview()
    {
    }

    /** What the server is, so the dashboard leaves out panels it can't fill: {@code { replicaSet, mongos, wiredTiger, version }}. */
    static Map<String, Object> info(MongoClient client)
    {
        MongoDatabase admin = client.getDatabase("admin");
        BsonDocument hello = admin.runCommand(new BsonDocument("hello", new BsonInt32(1)), BsonDocument.class);
        BsonDocument status = serverStatus(admin);
        Map<String, Object> info = new LinkedHashMap<>();
        info.put("replicaSet", hello.containsKey("setName"));
        info.put("mongos", "isdbgrid".equals(text(hello, "msg")));
        info.put("wiredTiger", status.containsKey("wiredTiger"));
        info.put("version", text(status, "version"));
        return info;
    }

    /** One sample: {@code { time, values, tables }}, the time from the server's clock. */
    static Map<String, Object> sample(MongoClient client)
    {
        MongoDatabase admin = client.getDatabase("admin");
        BsonDocument status = serverStatus(admin);
        Map<String, Object> values = new LinkedHashMap<>();
        for (String op : List.of("insert", "query", "update", "delete", "getmore", "command"))
        {
            values.put("ops." + op, number(status, "opcounters", op));
        }
        for (String kind : List.of("reads", "writes", "commands"))
        {
            values.put("latency." + kind, ratio(number(status, "opLatencies", kind, "latency"), number(status, "opLatencies", kind, "ops")));
        }
        values.put("connections.current", number(status, "connections", "current"));
        values.put("connections.available", number(status, "connections", "available"));
        values.put("network.in", number(status, "network", "bytesIn"));
        values.put("network.out", number(status, "network", "bytesOut"));
        values.put("cache.used", number(status, "wiredTiger", "cache", "bytes currently in the cache"));
        values.put("cache.dirty", number(status, "wiredTiger", "cache", "tracked dirty bytes in the cache"));
        values.put("cache.max", number(status, "wiredTiger", "cache", "maximum bytes configured"));
        values.put("queue.readers", number(status, "globalLock", "currentQueue", "readers"));
        values.put("queue.writers", number(status, "globalLock", "currentQueue", "writers"));
        values.put("docs.scanned", number(status, "metrics", "queryExecutor", "scannedObjects"));
        values.put("docs.returned", number(status, "metrics", "document", "returned"));
        Map<String, Object> lag = replicationLag(admin);
        if (lag != null)
        {
            values.put("repl.lag", lag);
        }

        Map<String, Object> sample = new LinkedHashMap<>();
        BsonValue localTime = status.get("localTime");
        sample.put("time", localTime != null
                && localTime.isDateTime() ? localTime.asDateTime()
                        .getValue()
                        : System.currentTimeMillis());
        sample.put("values", values);
        sample.put("tables", Map.of(TABLE_SLOWEST, slowestOperations(admin)));
        return sample;
    }

    private static BsonDocument serverStatus(MongoDatabase admin)
    {
        // Sections the overview doesn't read are left out: they are large on a busy server
        BsonDocument command = new BsonDocument("serverStatus", new BsonInt32(1)).append("locks", new BsonInt32(0))
                .append("tcmalloc", new BsonInt32(0))
                .append("maxTimeMS", new BsonInt32(COMMAND_MAX_TIME_MS));
        return admin.runCommand(command, BsonDocument.class);
    }

    /**
     * Seconds each secondary is behind the primary, by member ({@code host:port}); null when there is none to tell: the server isn't in a replica set (NoReplicationEnabled), is a mongos (no
     * such command), or the set has no primary to measure against. Arbiters have no optime and are left out.
     */
    static Map<String, Object> replicationLag(MongoDatabase admin)
    {
        BsonDocument status;
        try
        {
            status = admin.runCommand(new BsonDocument("replSetGetStatus", new BsonInt32(1)).append("maxTimeMS", new BsonInt32(COMMAND_MAX_TIME_MS)), BsonDocument.class);
        }
        catch (MongoCommandException e)
        {
            // serverStatus already succeeded, so this isn't a missing role: the lag just can't be told
            return null;
        }
        List<BsonDocument> members = status.getArray("members", new BsonArray())
                .stream()
                .filter(BsonValue::isDocument)
                .map(BsonValue::asDocument)
                .toList();
        Long primary = members.stream()
                .filter(member -> "PRIMARY".equals(text(member, "stateStr")))
                .map(MongoOverview::optime)
                .filter(optime -> optime != null)
                .findFirst()
                .orElse(null);
        if (primary == null)
        {
            return null;
        }
        Map<String, Object> lag = new LinkedHashMap<>();
        for (BsonDocument member : members)
        {
            Long optime = optime(member);
            if (optime != null
                    && !"PRIMARY".equals(text(member, "stateStr")))
            {
                lag.put(text(member, "name"), Math.max(0, primary - optime) / 1000d);
            }
        }
        return lag;
    }

    /**
     * The longest running active operations, longest first: op, namespace, seconds, plan summary and client. A server that refuses {@code currentOp} gives a one-cell table saying why, so the
     * rest of the sample still shows.
     */
    static Map<String, Object> slowestOperations(MongoDatabase admin)
    {
        List<String> columns = List.of("op", "ns", "seconds", "plan", "client");
        List<BsonDocument> operations;
        try
        {
            BsonDocument result = admin.runCommand(new BsonDocument("currentOp", BsonBoolean.TRUE).append("active", BsonBoolean.TRUE), BsonDocument.class);
            operations = result.getArray("inprog", new BsonArray())
                    .stream()
                    .filter(BsonValue::isDocument)
                    .map(BsonValue::asDocument)
                    // Not the currentOp that lists them
                    .filter(operation -> !(operation.get("command") instanceof BsonDocument command
                            && command.containsKey("currentOp")))
                    .sorted(Comparator.comparingDouble(MongoOverview::runningMicros)
                            .reversed())
                    .limit(SLOWEST_LIMIT)
                    .toList();
        }
        catch (MongoCommandException e)
        {
            return Map.of("columns", List.of("error"), "rows", List.of(List.of(e.getErrorMessage())));
        }
        List<List<Object>> rows = new ArrayList<>();
        for (BsonDocument operation : operations)
        {
            List<Object> row = new ArrayList<>();
            row.add(text(operation, "op"));
            row.add(text(operation, "ns"));
            row.add(Math.round(runningMicros(operation) / 100_000d) / 10d);
            row.add(text(operation, "planSummary"));
            row.add(operation.containsKey("client") ? text(operation, "client")
                    : text(operation, "client_s"));
            rows.add(row);
        }
        return Map.of("columns", columns, "rows", rows);
    }

    private static double runningMicros(BsonDocument operation)
    {
        Double micros = number(operation, "microsecs_running");
        if (micros != null)
        {
            return micros;
        }
        Double seconds = number(operation, "secs_running");
        return seconds != null ? seconds * 1_000_000d
                : 0d;
    }

    private static Long optime(BsonDocument member)
    {
        BsonValue optime = member.get("optimeDate");
        return optime != null
                && optime.isDateTime() ? optime.asDateTime()
                        .getValue()
                        : null;
    }

    private static Map<String, Object> ratio(Double numerator, Double denominator)
    {
        if (numerator == null
                || denominator == null)
        {
            return null;
        }
        Map<String, Object> ratio = new LinkedHashMap<>();
        ratio.put("numerator", numerator);
        ratio.put("denominator", denominator);
        return ratio;
    }

    /** The number at {@code path}, whatever its BSON type, or null when it is missing or not a number. */
    static Double number(BsonDocument document, String... path)
    {
        BsonValue value = document;
        for (String key : path)
        {
            if (value == null
                    || !value.isDocument())
            {
                return null;
            }
            value = value.asDocument()
                    .get(key);
        }
        return value != null
                && value.isNumber() ? value.asNumber()
                        .doubleValue()
                        : null;
    }

    private static String text(BsonDocument document, String key)
    {
        BsonValue value = document.get(key);
        return value != null
                && value.isString() ? value.asString()
                        .getValue()
                        : null;
    }
}
