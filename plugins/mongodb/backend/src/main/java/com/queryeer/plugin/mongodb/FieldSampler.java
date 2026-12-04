package com.queryeer.plugin.mongodb;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TreeSet;
import java.util.concurrent.TimeUnit;

import org.bson.BsonArray;
import org.bson.BsonDocument;
import org.bson.BsonValue;

import com.mongodb.client.MongoDatabase;
import com.queryeer.backend.api.metadata.MetadataNode;

/**
 * Infers a collection's fields from a random sample (MongoDB has no declared schema), as metadata nodes: structure only, never values.
 *
 * <p>
 * The result is one node named {@value #FIELDS} holding the top-level fields, {@code _id} first and then the most common. A field that holds embedded documents has their fields one level down as
 * children. Keys that dot notation cannot address (containing '.' or starting with '$') are left out one level down. An embedded document with more than {@value #MAX_CHILDREN} distinct keys is
 * keyed by data (ids or dates), so its keys are not listed: it gets one {@value #DYNAMIC_KEYS} child with the key count and the value types. Documents keyed by data at the top level list their
 * {@value #MAX_CHILDREN} most common keys (the real fields are among them) and end with a {@value #DYNAMIC_KEYS} node counting the others.
 * </p>
 */
final class FieldSampler
{
    static final String FIELDS = "fields";
    static final String KIND_FIELDS = "fields";
    static final String KIND_FIELD = "field";
    static final String KIND_DYNAMIC_KEYS = "dynamicKeys";
    /** The name of a {@value #KIND_DYNAMIC_KEYS} node: never a key dot notation can address one level down. */
    static final String DYNAMIC_KEYS = "*";
    /** The metadata cache's sample: up to this many documents, stopped by the server after {@link #MAX_TIME_MS}. */
    static final int SAMPLE_SIZE = 1000;
    static final long MAX_TIME_MS = 10_000;
    /** An embedded document with more distinct keys than this in the sample is collapsed into one {@value #KIND_DYNAMIC_KEYS} node. */
    static final int MAX_CHILDREN = 200;
    /** Upper bound on distinct top-level keys, and on distinct (parent, key) groups, the sample returns, keeping the $facet output well under 16 MB. */
    static final int MAX_NESTED = 5_000;
    /** Element types are read from the first this many elements of each sampled array. */
    static final int MAX_ELEMENTS = 50;

    private FieldSampler()
    {
    }

    /**
     * Samples {@code collection}. The {@value #FIELDS} node's attribute {@code sampled} is the number of documents read. Each field has {@code types} ($type names), {@code elementTypes} when it
     * held non-empty arrays (a query on an array field matches its elements), and {@code presence}: the percentage of sampled documents that have it, 0 meaning under 1%. Rounded, so a new random
     * sample of the same data rarely counts as a change.
     */
    static MetadataNode sample(MongoDatabase database, String collection, int sampleSize, long maxTimeMs)
    {
        List<BsonDocument> pipeline = List.of(BsonDocument.parse("{ \"$sample\": { \"size\": " + sampleSize + " } }"), BsonDocument.parse("""
                { "$facet": {
                    "sampled": [ { "$count": "n" } ],
                    "fields": [
                        { "$project": { "kv": { "$objectToArray": "$$ROOT" } } },
                        { "$unwind": "$kv" },
                        { "$group": { "_id": "$kv.k", "count": { "$sum": 1 }, "types": { "$addToSet": { "$type": "$kv.v" } }, "elementTypes": %s } },
                        { "$sort": { "count": -1 } },
                        { "$limit": %d }
                    ],
                    "nested": [
                        { "$project": { "kv": { "$objectToArray": "$$ROOT" } } },
                        { "$unwind": "$kv" },
                        { "$match": { "$expr": { "$eq": [ { "$type": "$kv.v" }, "object" ] } } },
                        { "$project": { "parent": "$kv.k", "sub": { "$objectToArray": "$kv.v" } } },
                        { "$unwind": "$sub" },
                        { "$group": { "_id": { "parent": "$parent", "key": "$sub.k" }, "count": { "$sum": 1 }, "types": { "$addToSet": { "$type": "$sub.v" } }, "elementTypes": %s } },
                        { "$sort": { "count": -1 } },
                        { "$limit": %d }
                    ]
                } }
                """.formatted(elementTypes("$kv.v"), MAX_NESTED, elementTypes("$sub.v"), MAX_NESTED)));
        BsonDocument facet = database.getCollection(collection, BsonDocument.class)
                .aggregate(pipeline)
                .maxTime(maxTimeMs, TimeUnit.MILLISECONDS)
                .first();
        if (facet == null)
        {
            return fieldsNode(0, List.of());
        }

        BsonArray sampledArray = facet.getArray("sampled", new BsonArray());
        long sampled = sampledArray.isEmpty() ? 0
                : sampledArray.get(0)
                        .asDocument()
                        .get("n")
                        .asNumber()
                        .longValue();

        BsonArray nestedGroups = facet.getArray("nested", new BsonArray());
        // The $limit above may have cut some parents' keys off: their key count is then a lower bound
        boolean nestedCut = nestedGroups.size() >= MAX_NESTED;
        Map<String, List<Sampled>> children = new LinkedHashMap<>();
        for (BsonValue value : nestedGroups)
        {
            BsonDocument group = value.asDocument();
            BsonDocument id = group.getDocument("_id");
            String parent = id.getString("parent")
                    .getValue();
            String key = id.getString("key")
                    .getValue();
            if (key.isEmpty()
                    || key.contains(".")
                    || key.startsWith("$"))
            {
                continue;
            }
            children.computeIfAbsent(parent, _ -> new ArrayList<>())
                    .add(sampled(key, group));
        }

        BsonArray topLevelGroups = facet.getArray("fields", new BsonArray());
        boolean topLevelCut = topLevelGroups.size() >= MAX_NESTED;
        List<Sampled> topLevel = new ArrayList<>();
        for (BsonValue value : topLevelGroups)
        {
            BsonDocument group = value.asDocument();
            topLevel.add(sampled(group.getString("_id")
                    .getValue(), group));
        }
        // _id first, then most common, then by name
        topLevel.sort(Comparator.<Sampled, Boolean>comparing(field -> !"_id".equals(field.name))
                .thenComparing(ORDER));
        // Documents keyed by data at the top level: the most common keys are listed (the real fields among them), the rest only counted
        List<Sampled> unlisted = List.of();
        if (topLevel.size() > MAX_CHILDREN)
        {
            unlisted = List.copyOf(topLevel.subList(MAX_CHILDREN, topLevel.size()));
            topLevel = List.copyOf(topLevel.subList(0, MAX_CHILDREN));
        }

        List<MetadataNode> fields = new ArrayList<>();
        for (Sampled field : topLevel)
        {
            List<Sampled> nested = children.getOrDefault(field.name, List.of());
            List<MetadataNode> childNodes;
            if (nested.size() > MAX_CHILDREN)
            {
                childNodes = List.of(dynamicKeys(nested, nestedCut));
            }
            else
            {
                childNodes = nested.stream()
                        .sorted(ORDER)
                        .map(child -> fieldNode(child, sampled, List.of()))
                        .toList();
            }
            fields.add(fieldNode(field, sampled, childNodes));
        }
        if (!unlisted.isEmpty())
        {
            fields.add(dynamicKeys(unlisted, topLevelCut));
        }
        return fieldsNode(sampled, fields);
    }

    /**
     * The fields of a {@value #FIELDS} node as dotted paths, embedded ones after their parent: {@code payload}, {@code payload.orderId}. A {@value #KIND_DYNAMIC_KEYS} node has no addressable
     * name, so it is left out.
     */
    static List<Field> flatten(MetadataNode fields)
    {
        long sampled = number(fields.attributes()
                .get("sampled"));
        List<Field> result = new ArrayList<>();
        for (MetadataNode field : fields.children())
        {
            if (!KIND_FIELD.equals(field.kind()))
            {
                continue;
            }
            result.add(field(field.name(), field, sampled));
            for (MetadataNode child : field.children())
            {
                if (KIND_FIELD.equals(child.kind()))
                {
                    result.add(field(field.name() + "." + child.name(), child, sampled));
                }
            }
        }
        return result;
    }

    /** A sampled field by its dotted path, for callers outside the cache's tree. */
    record Field(String path, List<String> types, int presence, long sampled)
    {
        /** "In all 5 sampled documents", "In 40% of 5 sampled documents". */
        String describe()
        {
            if (presence >= 100)
            {
                return "In all " + sampled + " sampled documents";
            }
            return "In " + (presence <= 0 ? "<1"
                    : String.valueOf(presence)) + "% of " + sampled + " sampled documents";
        }
    }

    private static Field field(String path, MetadataNode node, long sampled)
    {
        return new Field(path, strings(node.attributes()
                .get("types")), (int) number(node.attributes()
                        .get("presence")),
                sampled);
    }

    /** A {@value #FIELDS} node for a sample that failed: no fields, and why in {@code error}. */
    static MetadataNode failed(String error)
    {
        return new MetadataNode(FIELDS, KIND_FIELDS, Map.of("sampled", 0, "error", String.valueOf(error)), List.of(), false);
    }

    private static MetadataNode fieldsNode(long sampled, List<MetadataNode> fields)
    {
        return new MetadataNode(FIELDS, KIND_FIELDS, Map.of("sampled", sampled), fields, false);
    }

    private static MetadataNode fieldNode(Sampled field, long sampled, List<MetadataNode> children)
    {
        Map<String, Object> attributes = new LinkedHashMap<>();
        attributes.put("types", field.types);
        if (!field.elementTypes.isEmpty())
        {
            attributes.put("elementTypes", field.elementTypes);
        }
        attributes.put("presence", presence(field.count, sampled));
        return new MetadataNode(field.name, KIND_FIELD, attributes, children, false);
    }

    /** The keys of a data-keyed embedded document: how many there were and what their values were, never the keys themselves. */
    private static MetadataNode dynamicKeys(List<Sampled> keys, boolean countIsLowerBound)
    {
        TreeSet<String> types = new TreeSet<>();
        keys.forEach(key -> types.addAll(key.types));
        Map<String, Object> attributes = new LinkedHashMap<>();
        attributes.put("keyCount", keys.size());
        if (countIsLowerBound)
        {
            attributes.put("keyCountIsLowerBound", true);
        }
        attributes.put("types", List.copyOf(types));
        return MetadataNode.leaf(DYNAMIC_KEYS, KIND_DYNAMIC_KEYS, attributes);
    }

    /** Percent of the sample, rounded; 100 only when in every document, and 0 for under 1%. */
    static int presence(long count, long sampled)
    {
        if (sampled <= 0
                || count >= sampled)
        {
            return 100;
        }
        return (int) Math.min(99, Math.round(count * 100.0 / sampled));
    }

    /**
     * Accumulates the $type names of the elements of array values (the first {@value #MAX_ELEMENTS} of each), as a set of lists that {@link #sampled} flattens.
     */
    private static String elementTypes(String value)
    {
        return """
                { "$addToSet": { "$cond": [ { "$isArray": "%1$s" }, { "$map": { "input": { "$slice": [ "%1$s", %2$d ] }, "in": { "$type": "$$this" } } }, [] ] } }""".formatted(value,
                MAX_ELEMENTS);
    }

    private record Sampled(String name, List<String> types, List<String> elementTypes, long count)
    {
    }

    /** Most common first, then by name. */
    private static final Comparator<Sampled> ORDER = Comparator.<Sampled, Long>comparing(field -> -field.count)
            .thenComparing(field -> field.name.toLowerCase(Locale.ROOT));

    private static Sampled sampled(String name, BsonDocument group)
    {
        TreeSet<String> types = new TreeSet<>();
        for (BsonValue type : group.getArray("types", new BsonArray()))
        {
            types.add(type.asString()
                    .getValue());
        }
        TreeSet<String> elementTypes = new TreeSet<>();
        for (BsonValue list : group.getArray("elementTypes", new BsonArray()))
        {
            list.asArray()
                    .forEach(type -> elementTypes.add(type.asString()
                            .getValue()));
        }
        return new Sampled(name, List.copyOf(types), List.copyOf(elementTypes), group.get("count")
                .asNumber()
                .longValue());
    }

    private static long number(Object value)
    {
        return value instanceof Number number ? number.longValue()
                : 0;
    }

    private static List<String> strings(Object value)
    {
        if (!(value instanceof List<?> list))
        {
            return List.of();
        }
        return list.stream()
                .filter(String.class::isInstance)
                .map(String.class::cast)
                .toList();
    }
}
