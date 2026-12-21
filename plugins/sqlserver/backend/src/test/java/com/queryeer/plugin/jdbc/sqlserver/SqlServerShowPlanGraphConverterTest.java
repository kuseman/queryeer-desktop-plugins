package com.queryeer.plugin.jdbc.sqlserver;

import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.Assertions;
import org.junit.jupiter.api.Test;

import com.queryeer.backend.contract.graph.GraphDocument;
import com.queryeer.backend.contract.graph.GraphProperty;
import com.queryeer.backend.contract.graph.GraphPropertyGroup;
import com.queryeer.backend.contract.graph.GraphVertex;

class SqlServerShowPlanGraphConverterTest
{
    @Test
    void convertsShowPlanRelOpsToGraph()
    {
        String xml = """
                <ShowPlanXML xmlns=\"http://schemas.microsoft.com/sqlserver/2004/07/showplan\">
                  <BatchSequence>
                    <Batch>
                      <Statements>
                        <StmtSimple StatementText=\"select 1\">
                          <QueryPlan>
                            <RelOp NodeId=\"0\" PhysicalOp=\"SELECT\" LogicalOp=\"SELECT\" EstimateRows=\"1\" EstimatedTotalSubtreeCost=\"0.1\" Parallel=\"true\">
                              <Warnings NoJoinPredicate=\"true\" />
                              <RunTimeInformation>
                                <RunTimeCountersPerThread Thread=\"0\" ActualRows=\"6\" ActualExecutions=\"1\" ActualRowsRead=\"8\" ActualElapsedms=\"2\" ActualCPUms=\"1\" />
                                <RunTimeCountersPerThread Thread=\"1\" ActualRows=\"4\" ActualExecutions=\"1\" ActualRowsRead=\"5\" ActualElapsedms=\"3\" ActualCPUms=\"2\" />
                              </RunTimeInformation>
                              <ComputeScalar>
                                <RelOp NodeId=\"1\" PhysicalOp=\"Constant Scan\" LogicalOp=\"Constant Scan\" EstimateRows=\"1\" EstimatedTotalSubtreeCost=\"0.01\">
                                  <RunTimeInformation>
                                    <RunTimeCountersPerThread Thread=\"0\" ActualRows=\"10\" ActualExecutions=\"1\" />
                                  </RunTimeInformation>
                                </RelOp>
                              </ComputeScalar>
                            </RelOp>
                          </QueryPlan>
                        </StmtSimple>
                      </Statements>
                    </Batch>
                  </BatchSequence>
                </ShowPlanXML>
                """;

        GraphDocument graph = SqlServerShowPlanGraphConverter.convert(xml, "plan");

        Assertions.assertEquals("plan", graph.id());
        Assertions.assertEquals(2, graph.vertices()
                .size());
        Assertions.assertEquals(1, graph.edges()
                .size());
        Assertions.assertEquals("SELECT", graph.vertices()
                .getFirst()
                .label());
        Assertions.assertEquals("Cost: 90%", graph.vertices()
                .getFirst()
                .description());
        Assertions.assertEquals("#7f1d1d", graph.vertices()
                .getFirst()
                .style()
                .backgroundColor());
        Assertions.assertEquals("#f87171", graph.vertices()
                .getFirst()
                .style()
                .borderColor());
        Assertions.assertEquals("Cost: 10%", graph.vertices()
                .stream()
                .filter(vertex -> "relop-1".equals(vertex.id()))
                .findFirst()
                .orElseThrow()
                .description());
        Assertions.assertEquals("#713f12", graph.vertices()
                .stream()
                .filter(vertex -> "relop-1".equals(vertex.id()))
                .findFirst()
                .orElseThrow()
                .style()
                .backgroundColor());
        Assertions.assertEquals(2, graph.vertices()
                .getFirst()
                .overlays()
                .size());
        Assertions.assertTrue(graph.edges()
                .getFirst()
                .style()
                .width() > 2D);
        Assertions.assertEquals("10 rows", graph.edges()
                .getFirst()
                .label());
        Assertions.assertTrue(graph.edges()
                .getFirst()
                .properties()
                .getFirst()
                .properties()
                .stream()
                .anyMatch(property -> "actualRows".equals(property.id())
                        && Double.valueOf(10D)
                                .equals(property.value())));
        List<GraphProperty> runtimeProperties = graph.vertices()
                .getFirst()
                .properties()
                .stream()
                .filter(group -> "runtime".equals(group.id()))
                .findFirst()
                .orElseThrow()
                .properties();
        Assertions.assertTrue(runtimeProperties.stream()
                .anyMatch(property -> "actualRowsRead".equals(property.id())
                        && Double.valueOf(13D)
                                .equals(property.value())));
        Assertions.assertTrue(runtimeProperties.stream()
                .anyMatch(property -> "runtimeThreadCount".equals(property.id())
                        && Double.valueOf(2D)
                                .equals(property.value())));
        Assertions.assertTrue(runtimeProperties.stream()
                .anyMatch(property -> "runtimeThread-1-ActualCPUms".equals(property.id())
                        && Double.valueOf(2D)
                                .equals(property.value())));
        Assertions.assertTrue(graph.vertices()
                .getFirst()
                .properties()
                .stream()
                .filter(group -> "estimates".equals(group.id()))
                .flatMap(group -> group.properties()
                        .stream())
                .anyMatch(property -> "estimatedCostPercent".equals(property.id())
                        && Double.valueOf(90D)
                                .equals(property.value())));
        Assertions.assertEquals(100D, graph.vertices()
                .stream()
                .flatMap(vertex -> vertex.properties()
                        .stream())
                .filter(group -> "estimates".equals(group.id()))
                .flatMap(group -> group.properties()
                        .stream())
                .filter(property -> "estimatedCostPercent".equals(property.id()))
                .mapToDouble(property -> (Double) property.value())
                .sum(), 0.0001D);
        Assertions.assertTrue(SqlServerShowPlanGraphConverter.isShowPlanXml(xml));
    }

    @Test
    void doesNotPropagateChildRuntimeInformationToParentOperators()
    {
        String xml = """
                <ShowPlanXML xmlns=\"http://schemas.microsoft.com/sqlserver/2004/07/showplan\">
                  <BatchSequence>
                    <Batch>
                      <Statements>
                        <StmtSimple StatementText=\"select 1\">
                          <QueryPlan>
                            <RelOp NodeId=\"0\" PhysicalOp=\"SELECT\" LogicalOp=\"SELECT\" EstimateRows=\"1\" EstimatedTotalSubtreeCost=\"0.1\">
                              <ComputeScalar>
                                <RelOp NodeId=\"1\" PhysicalOp=\"Constant Scan\" LogicalOp=\"Constant Scan\" EstimateRows=\"1\" EstimatedTotalSubtreeCost=\"0.01\">
                                  <RunTimeInformation>
                                    <RunTimeCountersPerThread Thread=\"0\" ActualRows=\"7\" ActualExecutions=\"1\" />
                                  </RunTimeInformation>
                                </RelOp>
                              </ComputeScalar>
                            </RelOp>
                          </QueryPlan>
                        </StmtSimple>
                      </Statements>
                    </Batch>
                  </BatchSequence>
                </ShowPlanXML>
                """;

        GraphDocument graph = SqlServerShowPlanGraphConverter.convert(xml, "plan");
        GraphVertex parent = graph.vertices()
                .stream()
                .filter(vertex -> "relop-0".equals(vertex.id()))
                .findFirst()
                .orElseThrow();
        GraphVertex child = graph.vertices()
                .stream()
                .filter(vertex -> "relop-1".equals(vertex.id()))
                .findFirst()
                .orElseThrow();

        Assertions.assertTrue(parent.properties()
                .stream()
                .noneMatch(group -> "runtime".equals(group.id())));
        Assertions.assertTrue(child.properties()
                .stream()
                .filter(group -> "runtime".equals(group.id()))
                .flatMap(group -> group.properties()
                        .stream())
                .anyMatch(property -> "actualRows".equals(property.id())
                        && Double.valueOf(7D)
                                .equals(property.value())));
    }

    @Test
    void doesNotPropagateChildWarningsToParentOperators()
    {
        String xml = """
                <ShowPlanXML xmlns=\"http://schemas.microsoft.com/sqlserver/2004/07/showplan\">
                  <BatchSequence>
                    <Batch>
                      <Statements>
                        <StmtSimple StatementText=\"select 1\">
                          <QueryPlan>
                            <RelOp NodeId=\"0\" PhysicalOp=\"SELECT\" LogicalOp=\"SELECT\" EstimateRows=\"1\" EstimatedTotalSubtreeCost=\"0.1\">
                              <ComputeScalar>
                                <RelOp NodeId=\"1\" PhysicalOp=\"Constant Scan\" LogicalOp=\"Constant Scan\" EstimateRows=\"1\" EstimatedTotalSubtreeCost=\"0.01\">
                                  <Warnings NoJoinPredicate=\"true\" />
                                </RelOp>
                              </ComputeScalar>
                            </RelOp>
                          </QueryPlan>
                        </StmtSimple>
                      </Statements>
                    </Batch>
                  </BatchSequence>
                </ShowPlanXML>
                """;

        GraphDocument graph = SqlServerShowPlanGraphConverter.convert(xml, "plan");

        GraphVertex parent = graph.vertices()
                .stream()
                .filter(vertex -> "relop-0".equals(vertex.id()))
                .findFirst()
                .orElseThrow();
        GraphVertex child = graph.vertices()
                .stream()
                .filter(vertex -> "relop-1".equals(vertex.id()))
                .findFirst()
                .orElseThrow();

        Assertions.assertTrue(parent.overlays()
                .isEmpty());
        Assertions.assertEquals(1, child.overlays()
                .size());
        Assertions.assertEquals("warning", child.overlays()
                .getFirst()
                .kind());
        Assertions.assertNull(child.overlays()
                .getFirst()
                .title());
        Assertions.assertTrue(child.properties()
                .stream()
                .filter(group -> "warnings".equals(group.id()))
                .flatMap(group -> group.properties()
                        .stream())
                .anyMatch(property -> "warning-0".equals(property.id())
                        && "No join predicate".equals(property.value())));
    }

    @Test
    void addsMissingIndexRecommendationsToRootProperties()
    {
        String xml = """
                <ShowPlanXML xmlns=\"http://schemas.microsoft.com/sqlserver/2004/07/showplan\">
                  <BatchSequence>
                    <Batch>
                      <Statements>
                        <StmtSimple StatementText=\"select * from dbo.Users where Email = @email\">
                          <QueryPlan>
                            <MissingIndexes>
                              <MissingIndexGroup Impact=\"82.5\">
                                <MissingIndex Database=\"[db]\" Schema=\"[dbo]\" Table=\"[Users]\">
                                  <ColumnGroup Usage=\"EQUALITY\">
                                    <Column Name=\"[Email]\" ColumnId=\"2\" />
                                  </ColumnGroup>
                                  <ColumnGroup Usage=\"INCLUDE\">
                                    <Column Name=\"[Name]\" ColumnId=\"3\" />
                                  </ColumnGroup>
                                </MissingIndex>
                              </MissingIndexGroup>
                            </MissingIndexes>
                            <RelOp NodeId=\"0\" PhysicalOp=\"SELECT\" LogicalOp=\"SELECT\" EstimateRows=\"1\" EstimatedTotalSubtreeCost=\"0.1\" />
                          </QueryPlan>
                        </StmtSimple>
                      </Statements>
                    </Batch>
                  </BatchSequence>
                </ShowPlanXML>
                """;

        GraphDocument graph = SqlServerShowPlanGraphConverter.convert(xml, "plan");
        GraphVertex root = graph.vertices()
                .getFirst();
        GraphPropertyGroup missingIndexGroup = root.properties()
                .stream()
                .filter(group -> "missingIndexes".equals(group.id()))
                .findFirst()
                .orElseThrow();

        Assertions.assertTrue(root.overlays()
                .stream()
                .anyMatch(overlay -> "warning".equals(overlay.kind())));
        Assertions.assertTrue(missingIndexGroup.properties()
                .stream()
                .anyMatch(property -> "missingIndex-1-equality-1".equals(property.id())
                        && "Email".equals(property.value())));
        Assertions.assertTrue(missingIndexGroup.properties()
                .stream()
                .anyMatch(property -> "missingIndex-1-include-1".equals(property.id())
                        && "Name".equals(property.value())));
        Assertions.assertTrue(missingIndexGroup.properties()
                .stream()
                .anyMatch(property -> "missingIndex-1-createIndex".equals(property.id())
                        && "CREATE NONCLUSTERED INDEX [IX_Users_Email] ON [db].[dbo].[Users] ([Email]) INCLUDE ([Name]);".equals(property.value())));
    }

    @Test
    void extractsPredicatesFromScalarOperatorAttributesWithoutChildPropagation()
    {
        String xml = """
                <ShowPlanXML xmlns=\"http://schemas.microsoft.com/sqlserver/2004/07/showplan\">
                  <BatchSequence>
                    <Batch>
                      <Statements>
                        <StmtSimple StatementText=\"select * from dbo.Users where Email = @email\">
                          <QueryPlan>
                            <RelOp NodeId=\"0\" PhysicalOp=\"Nested Loops\" LogicalOp=\"Inner Join\" EstimateRows=\"1\" EstimatedTotalSubtreeCost=\"0.1\">
                              <NestedLoops>
                                <RelOp NodeId=\"1\" PhysicalOp=\"Index Seek\" LogicalOp=\"Index Seek\" EstimateRows=\"1\" EstimatedTotalSubtreeCost=\"0.01\">
                                  <IndexScan>
                                    <SeekPredicates>
                                      <SeekPredicateNew>
                                        <SeekKeys>
                                          <Prefix ScanType=\"EQ\">
                                            <RangeColumns>
                                              <ColumnReference Database=\"[db]\" Schema=\"[dbo]\" Table=\"[Users]\" Column=\"Email\" />
                                            </RangeColumns>
                                            <RangeExpressions>
                                              <ScalarOperator ScalarString=\"[dbo].[Users].[Email]=[@email]\" />
                                            </RangeExpressions>
                                          </Prefix>
                                        </SeekKeys>
                                      </SeekPredicateNew>
                                    </SeekPredicates>
                                  </IndexScan>
                                </RelOp>
                                <RelOp NodeId=\"2\" PhysicalOp=\"Filter\" LogicalOp=\"Filter\" EstimateRows=\"1\" EstimatedTotalSubtreeCost=\"0.01\">
                                  <Filter>
                                    <Predicate>
                                      <ScalarOperator ScalarString=\"[dbo].[Users].[IsActive]=(1)\" />
                                    </Predicate>
                                  </Filter>
                                </RelOp>
                              </NestedLoops>
                            </RelOp>
                          </QueryPlan>
                        </StmtSimple>
                      </Statements>
                    </Batch>
                  </BatchSequence>
                </ShowPlanXML>
                """;

        GraphDocument graph = SqlServerShowPlanGraphConverter.convert(xml, "plan");
        GraphVertex parent = graph.vertices()
                .stream()
                .filter(vertex -> "relop-0".equals(vertex.id()))
                .findFirst()
                .orElseThrow();
        GraphVertex seek = graph.vertices()
                .stream()
                .filter(vertex -> "relop-1".equals(vertex.id()))
                .findFirst()
                .orElseThrow();
        GraphVertex filter = graph.vertices()
                .stream()
                .filter(vertex -> "relop-2".equals(vertex.id()))
                .findFirst()
                .orElseThrow();

        Assertions.assertTrue(parent.properties()
                .stream()
                .noneMatch(group -> "predicates".equals(group.id())));
        Assertions.assertTrue(seek.properties()
                .stream()
                .filter(group -> "predicates".equals(group.id()))
                .flatMap(group -> group.properties()
                        .stream())
                .anyMatch(property -> "seekPredicates".equals(property.id())
                        && "[dbo].[Users].[Email]=[@email]".equals(property.value())));
        Assertions.assertTrue(filter.properties()
                .stream()
                .filter(group -> "predicates".equals(group.id()))
                .flatMap(group -> group.properties()
                        .stream())
                .anyMatch(property -> "predicate".equals(property.id())
                        && "[dbo].[Users].[IsActive]=(1)".equals(property.value())));
    }

    @Test
    void extractsOutputColumnsAndDefinedValuesWithoutChildPropagation()
    {
        String xml = """
                <ShowPlanXML xmlns=\"http://schemas.microsoft.com/sqlserver/2004/07/showplan\">
                  <BatchSequence>
                    <Batch>
                      <Statements>
                        <StmtSimple StatementText=\"select Name + Surname from dbo.Users\">
                          <QueryPlan>
                            <RelOp NodeId=\"0\" PhysicalOp=\"Compute Scalar\" LogicalOp=\"Compute Scalar\" EstimateRows=\"1\" EstimatedTotalSubtreeCost=\"0.1\">
                              <OutputList>
                                <ColumnReference Database=\"[db]\" Schema=\"[dbo]\" Table=\"[Users]\" Column=\"FullName\" />
                              </OutputList>
                              <ComputeScalar>
                                <DefinedValues>
                                  <DefinedValue>
                                    <ColumnReference Column=\"FullName\" />
                                    <ScalarOperator ScalarString=\"[dbo].[Users].[Name]+[dbo].[Users].[Surname]\" />
                                  </DefinedValue>
                                </DefinedValues>
                                <RelOp NodeId=\"1\" PhysicalOp=\"Index Scan\" LogicalOp=\"Index Scan\" EstimateRows=\"1\" EstimatedTotalSubtreeCost=\"0.01\">
                                  <OutputList>
                                    <ColumnReference Database=\"[db]\" Schema=\"[dbo]\" Table=\"[Users]\" Column=\"Name\" />
                                  </OutputList>
                                </RelOp>
                              </ComputeScalar>
                            </RelOp>
                          </QueryPlan>
                        </StmtSimple>
                      </Statements>
                    </Batch>
                  </BatchSequence>
                </ShowPlanXML>
                """;

        GraphDocument graph = SqlServerShowPlanGraphConverter.convert(xml, "plan");
        List<GraphProperty> parentColumns = graph.vertices()
                .stream()
                .filter(vertex -> "relop-0".equals(vertex.id()))
                .findFirst()
                .orElseThrow()
                .properties()
                .stream()
                .filter(group -> "columns".equals(group.id()))
                .flatMap(group -> group.properties()
                        .stream())
                .toList();

        Assertions.assertTrue(parentColumns.stream()
                .anyMatch(property -> "outputColumn-1".equals(property.id())
                        && "db.dbo.Users.FullName".equals(property.value())));
        Assertions.assertTrue(parentColumns.stream()
                .anyMatch(property -> "definedValue-1".equals(property.id())
                        && "FullName = [dbo].[Users].[Name]+[dbo].[Users].[Surname]".equals(property.value())));
        Assertions.assertFalse(parentColumns.stream()
                .anyMatch(property -> String.valueOf(property.value())
                        .contains("Name, db.dbo.Users.Name")));
    }

    @Test
    void extractsTableSpoolTargetNodeId()
    {
        String xml = """
                <ShowPlanXML xmlns=\"http://schemas.microsoft.com/sqlserver/2004/07/showplan\">
                  <BatchSequence>
                    <Batch>
                      <Statements>
                        <StmtSimple StatementText=\"select * from dbo.Users\">
                          <QueryPlan>
                            <RelOp NodeId=\"10\" PhysicalOp=\"Nested Loops\" LogicalOp=\"Inner Join\" EstimateRows=\"1\" EstimatedTotalSubtreeCost=\"0.2\">
                              <NestedLoops>
                                <RelOp NodeId=\"0\" PhysicalOp=\"Table Spool\" LogicalOp=\"Lazy Spool\" EstimateRows=\"1\" EstimatedTotalSubtreeCost=\"0.1\">
                                  <Spool PrimaryNodeId=\"42\">
                                    <RelOp NodeId=\"1\" PhysicalOp=\"Index Scan\" LogicalOp=\"Index Scan\" EstimateRows=\"1\" EstimatedTotalSubtreeCost=\"0.01\">
                                      <IndexScan TargetNodeId=\"99\" />
                                    </RelOp>
                                  </Spool>
                                </RelOp>
                                <RelOp NodeId=\"42\" PhysicalOp=\"Table Spool\" LogicalOp=\"Eager Spool\" EstimateRows=\"1\" EstimatedTotalSubtreeCost=\"0.05\" />
                              </NestedLoops>
                            </RelOp>
                          </QueryPlan>
                        </StmtSimple>
                      </Statements>
                    </Batch>
                  </BatchSequence>
                </ShowPlanXML>
                """;

        GraphDocument graph = SqlServerShowPlanGraphConverter.convert(xml, "plan");
        List<GraphProperty> operatorProperties = graph.vertices()
                .stream()
                .filter(vertex -> "relop-0".equals(vertex.id()))
                .findFirst()
                .orElseThrow()
                .properties()
                .stream()
                .filter(group -> "operator".equals(group.id()))
                .flatMap(group -> group.properties()
                        .stream())
                .toList();

        Assertions.assertTrue(operatorProperties.stream()
                .anyMatch(property -> "targetNodeId".equals(property.id())
                        && "42".equals(property.value())));
        Assertions.assertFalse(operatorProperties.stream()
                .anyMatch(property -> "99".equals(property.value())));
        Assertions.assertTrue(graph.edges()
                .stream()
                .anyMatch(edge -> "spool target".equals(edge.kind())
                        && "relop-0".equals(edge.sourceVertexId())
                        && "relop-42".equals(edge.targetVertexId())
                        && edge.style()
                                .dash()));
    }

    // The showplan/*.xml fixtures are plans SQL Server 2022 (16.0.4205.1) returned for a 50,000 row table dbo.t(id int primary key, code varchar(20) indexed, payload char(200))

    @Test
    void actualPlanHasStatementTotals()
    {
        // select top 1000 id, payload from dbo.t order by payload desc option (maxdop 1), with STATISTICS XML
        GraphDocument graph = SqlServerShowPlanGraphConverter.convert(fixture("actual-top-sort.xml"), "plan");

        Map<String, GraphProperty> statement = statementProperties(graph);
        Assertions.assertEquals(List.of("cpuMs", "elapsedMs", "compileMs", "memoryGrantKb", "logicalReads", "physicalReads"), List.copyOf(statement.keySet()));
        assertProperty(statement, "cpuMs", 37D, "ms");
        assertProperty(statement, "elapsedMs", 37D, "ms");
        assertProperty(statement, "compileMs", 0D, "ms");
        assertProperty(statement, "memoryGrantKb", 17688D, "KB");
        Assertions.assertEquals("Memory grant", statement.get("memoryGrantKb")
                .label());
        // The operators' ActualLogicalReads: 0 for the Sort, 1478 for the Clustered Index Scan
        assertProperty(statement, "logicalReads", 1478D, null);
        assertProperty(statement, "physicalReads", 0D, null);
        Assertions.assertEquals("statement", graph.properties()
                .getFirst()
                .id());
        Assertions.assertEquals(1478D, vertexProperty(graph, "relop-1", "actualLogicalReads"));
    }

    @Test
    void actualPlanStatementWarningsAreReadableAndOnTheRoot()
    {
        // select id from dbo.t where code = 42: code is varchar, so both sides are converted
        GraphDocument graph = SqlServerShowPlanGraphConverter.convert(fixture("actual-implicit-convert.xml"), "plan");

        Map<String, GraphProperty> statement = statementProperties(graph);
        assertProperty(statement, "cpuMs", 3D, "ms");
        assertProperty(statement, "elapsedMs", 3D, "ms");
        assertProperty(statement, "logicalReads", 114D, null);
        // A real 0: the attribute is there
        assertProperty(statement, "memoryGrantKb", 0D, "KB");
        Assertions.assertEquals("Type conversion in expression (CONVERT_IMPLICIT(int,[master].[dbo].[t].[code],0)) may affect \"Cardinality Estimate\" in query plan choice; "
                                + "Type conversion in expression (CONVERT_IMPLICIT(int,[master].[dbo].[t].[code],0)=CONVERT_IMPLICIT(int,[@1],0)) may affect \"Seek Plan\" in query plan choice",
                statement.get("warnings")
                        .value());

        // QueryPlan/Warnings belong to no operator: the root shows them
        GraphVertex root = graph.vertices()
                .getFirst();
        Assertions.assertTrue(root.overlays()
                .stream()
                .anyMatch(overlay -> "warning".equals(overlay.kind())));
        Assertions.assertEquals(2, root.properties()
                .stream()
                .filter(group -> "warnings".equals(group.id()))
                .findFirst()
                .orElseThrow()
                .properties()
                .size());
    }

    @Test
    void operatorWarningsAreInTheStatementWarnings()
    {
        // A table variable estimated at one row: the sort's grant is too small and it spills
        GraphDocument graph = SqlServerShowPlanGraphConverter.convert(fixture("actual-sort-spill.xml"), "plan");

        Map<String, GraphProperty> statement = statementProperties(graph);
        assertProperty(statement, "cpuMs", 324D, "ms");
        assertProperty(statement, "elapsedMs", 342D, "ms");
        assertProperty(statement, "memoryGrantKb", 1024D, "KB");
        assertProperty(statement, "logicalReads", 1316D, null);
        Assertions.assertEquals("Sort (node 0): Spilled to tempdb (spill level 2, spilled threads 1); "
                                + "Sort (node 0): Sort wrote 2040 pages to and read 2040 pages from tempdb (granted 1024 KB, used 1024 KB)",
                statement.get("warnings")
                        .value());
        // The operator shows its spill too
        Assertions.assertTrue(graph.vertices()
                .getFirst()
                .overlays()
                .stream()
                .anyMatch(overlay -> "warning".equals(overlay.kind())));
    }

    @Test
    void estimatedBatchPlanHasTheDrawnStatementsTotals()
    {
        // SHOWPLAN_XML of "declare @x int = 1; select id from dbo.t where code = 42; select top 1000 ...": one document, three statements. The first with a plan is drawn
        GraphDocument graph = SqlServerShowPlanGraphConverter.convert(fixture("estimated-batch.xml"), "plan");

        Assertions.assertEquals("Index Scan", graph.vertices()
                .getFirst()
                .label());
        Assertions.assertEquals(1, graph.vertices()
                .size());
        Map<String, GraphProperty> statement = statementProperties(graph);
        Assertions.assertEquals(List.of("compileMs", "memoryGrantKb", "warnings"), List.copyOf(statement.keySet()));
        // Estimated: GrantedMemory is 0, the desired grant is what it would ask for
        assertProperty(statement, "memoryGrantKb", 0D, "KB");
        Assertions.assertEquals("Memory grant (desired)", statement.get("memoryGrantKb")
                .label());
        Assertions.assertTrue(((String) statement.get("warnings")
                .value()).startsWith("Type conversion in expression (CONVERT_IMPLICIT"));
    }

    @Test
    void estimatedPlanReportsTheDesiredMemoryGrant()
    {
        String xml = """
                <ShowPlanXML xmlns="http://schemas.microsoft.com/sqlserver/2004/07/showplan" Version="1.564" Build="16.0.4205.1">
                  <BatchSequence><Batch><Statements>
                    <StmtSimple StatementText="select top 1000 id, payload from dbo.t order by payload desc option (maxdop 1)" StatementId="1" StatementType="SELECT">
                      <QueryPlan NonParallelPlanReason="MaxDOPSetToOne" CachedPlanSize="16" CompileTime="2" CompileCPU="2" CompileMemory="120">
                        <MemoryGrantInfo SerialRequiredMemory="512" SerialDesiredMemory="17688" GrantedMemory="0" MaxUsedMemory="0" />
                        <RelOp NodeId="0" PhysicalOp="Sort" LogicalOp="TopN Sort" EstimateRows="1000" EstimatedTotalSubtreeCost="4.74094" />
                      </QueryPlan>
                    </StmtSimple>
                  </Statements></Batch></BatchSequence>
                </ShowPlanXML>
                """;

        Map<String, GraphProperty> statement = statementProperties(SqlServerShowPlanGraphConverter.convert(xml, "plan"));

        Assertions.assertEquals(List.of("compileMs", "memoryGrantKb"), List.copyOf(statement.keySet()));
        assertProperty(statement, "compileMs", 2D, "ms");
        assertProperty(statement, "memoryGrantKb", 17688D, "KB");
    }

    @Test
    void missingElementsGiveNoStatementProperty()
    {
        // An actual plan from a server before QueryTimeStats (SQL Server 2016 SP1): runtime counters without reads, no compile time, no memory grant
        String xml = """
                <ShowPlanXML xmlns="http://schemas.microsoft.com/sqlserver/2004/07/showplan">
                  <BatchSequence><Batch><Statements>
                    <StmtSimple StatementText="select 1">
                      <QueryPlan>
                        <RelOp NodeId="0" PhysicalOp="Constant Scan" LogicalOp="Constant Scan" EstimateRows="1" EstimatedTotalSubtreeCost="0.0000011">
                          <RunTimeInformation>
                            <RunTimeCountersPerThread Thread="0" ActualRows="1" ActualExecutions="1" />
                          </RunTimeInformation>
                        </RelOp>
                      </QueryPlan>
                    </StmtSimple>
                  </Statements></Batch></BatchSequence>
                </ShowPlanXML>
                """;

        GraphDocument graph = SqlServerShowPlanGraphConverter.convert(xml, "plan");

        Assertions.assertNull(graph.properties());
        Assertions.assertEquals(1, graph.vertices()
                .size());

        // A grant in an actual plan without QueryTimeStats is the granted one
        GraphDocument withGrant = SqlServerShowPlanGraphConverter.convert(xml.replace("<QueryPlan>", "<QueryPlan><MemoryGrantInfo SerialRequiredMemory=\"512\" SerialDesiredMemory=\"800\" GrantedMemory=\"1024\" />"),
                "plan");
        Map<String, GraphProperty> statement = statementProperties(withGrant);
        Assertions.assertEquals(List.of("memoryGrantKb"), List.copyOf(statement.keySet()));
        assertProperty(statement, "memoryGrantKb", 1024D, "KB");
    }

    @Test
    void missingIndexesAreInTheStatementWarnings()
    {
        String xml = """
                <ShowPlanXML xmlns="http://schemas.microsoft.com/sqlserver/2004/07/showplan">
                  <BatchSequence><Batch><Statements>
                    <StmtSimple StatementText="select * from dbo.Users where Email = @email">
                      <QueryPlan CompileTime="1">
                        <MissingIndexes>
                          <MissingIndexGroup Impact="82.5">
                            <MissingIndex Database="[db]" Schema="[dbo]" Table="[Users]">
                              <ColumnGroup Usage="EQUALITY"><Column Name="[Email]" ColumnId="2" /></ColumnGroup>
                            </MissingIndex>
                          </MissingIndexGroup>
                        </MissingIndexes>
                        <RelOp NodeId="0" PhysicalOp="Clustered Index Scan" LogicalOp="Clustered Index Scan" EstimateRows="1" EstimatedTotalSubtreeCost="0.1" />
                      </QueryPlan>
                    </StmtSimple>
                  </Statements></Batch></BatchSequence>
                </ShowPlanXML>
                """;

        Map<String, GraphProperty> statement = statementProperties(SqlServerShowPlanGraphConverter.convert(xml, "plan"));

        Assertions.assertEquals("Missing index on Users (impact 82.5%) equality: Email", statement.get("warnings")
                .value());
    }

    private static String fixture(String name)
    {
        try (InputStream stream = SqlServerShowPlanGraphConverterTest.class.getResourceAsStream("/showplan/" + name))
        {
            Assertions.assertNotNull(stream, name);
            return new String(stream.readAllBytes(), StandardCharsets.UTF_8);
        }
        catch (IOException e)
        {
            throw new UncheckedIOException(e);
        }
    }

    private static Map<String, GraphProperty> statementProperties(GraphDocument graph)
    {
        Assertions.assertNotNull(graph.properties());
        Assertions.assertEquals(1, graph.properties()
                .size());
        GraphPropertyGroup group = graph.properties()
                .getFirst();
        Assertions.assertEquals("statement", group.id());
        Map<String, GraphProperty> properties = new LinkedHashMap<>();
        for (GraphProperty property : group.properties())
        {
            properties.put(property.id(), property);
        }
        return properties;
    }

    private static void assertProperty(Map<String, GraphProperty> properties, String id, Double value, String unit)
    {
        GraphProperty property = properties.get(id);
        Assertions.assertNotNull(property, id);
        Assertions.assertEquals(value, property.value(), id);
        Assertions.assertEquals(unit, property.unit(), id);
    }

    private static Object vertexProperty(GraphDocument graph, String vertexId, String propertyId)
    {
        return graph.vertices()
                .stream()
                .filter(vertex -> vertexId.equals(vertex.id()))
                .flatMap(vertex -> vertex.properties()
                        .stream())
                .flatMap(group -> group.properties()
                        .stream())
                .filter(property -> propertyId.equals(property.id()))
                .map(GraphProperty::value)
                .findFirst()
                .orElse(null);
    }
}
