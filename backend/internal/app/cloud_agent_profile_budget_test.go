package app

import (
	"testing"

	"yingce/backend/internal/model"
)

func TestCloudAgentProfileBudgetPersistsMergesAndValidates(t *testing.T) {
	s, projectID, canvasID := cloudAgentProfileFixture(t)
	userView := saveAgentProfileForTest(t, s, "user", AgentProfileRequest{
		Scope: model.AgentProfileScopeUser, Content: "偏好", Revision: 0,
		Budget: &AgentBudget{MaxCredits: 350, MaxGenerationTasks: 12, MaxVideoSeconds: 90},
	})
	if userView.Layers[0].Budget == nil || userView.Layers[0].Budget.MaxCredits != 350 || userView.Layers[0].Budget.MaxGenerationTasks != 12 || userView.Layers[0].Budget.MaxVideoSeconds != 90 {
		t.Fatalf("user budget not persisted: %+v", userView.Layers[0])
	}

	// 重新读取仍然存在
	reloaded, err := s.CloudAgentProfileForScope("user", projectID, canvasID)
	if err != nil {
		t.Fatal(err)
	}
	if reloaded.Layers[0].Budget == nil || reloaded.Layers[0].Budget.MaxCredits != 350 {
		t.Fatalf("budget lost on reload: %+v", reloaded.Layers[0])
	}

	// 只改预算也会推进 revision
	updated := saveAgentProfileForTest(t, s, "user", AgentProfileRequest{
		Scope: model.AgentProfileScopeUser, Content: "偏好", Revision: userView.Layers[0].Revision,
		Budget: &AgentBudget{MaxCredits: 500},
	})
	if updated.Layers[0].Budget == nil || updated.Layers[0].Budget.MaxCredits != 500 || updated.Layers[0].Revision != userView.Layers[0].Revision+1 {
		t.Fatalf("budget update failed: %+v", updated.Layers[0])
	}
	if updated.Layers[0].Hash == userView.Layers[0].Hash {
		t.Fatal("hash must change when budget changes")
	}

	// 旧 revision 应冲突
	if _, err := s.UpdateCloudAgentProfile("user", AgentProfileRequest{
		Scope: model.AgentProfileScopeUser, Content: "偏好", Revision: userView.Layers[0].Revision,
		Budget: &AgentBudget{MaxCredits: 1},
	}); err == nil {
		t.Fatal("stale revision accepted")
	}

	// 项目层独立设置预算
	projectView := saveAgentProfileForTest(t, s, "user", AgentProfileRequest{
		Scope: model.AgentProfileScopeProject, ProjectID: projectID, Content: "",
		Budget: &AgentBudget{MaxCredits: 250, MaxVideoSeconds: 30},
	})
	if len(projectView.Layers) != 2 || projectView.Layers[1].Budget == nil || projectView.Layers[1].Budget.MaxCredits != 250 {
		t.Fatalf("project budget not persisted: %+v", projectView.Layers)
	}

	// 非法预算被拒绝
	for _, budget := range []*AgentBudget{
		{MaxCredits: 0}, {MaxCredits: -1}, {MaxCredits: 1000001},
		{MaxCredits: 100, MaxGenerationTasks: -1}, {MaxCredits: 100, MaxVideoSeconds: -1},
	} {
		if _, err := s.UpdateCloudAgentProfile("user", AgentProfileRequest{
			Scope: model.AgentProfileScopeUser, Content: "", Revision: updated.Layers[0].Revision, Budget: budget,
		}); err == nil {
			t.Fatalf("invalid budget accepted: %+v", budget)
		}
	}
}

func TestCloudAgentProfileBudgetWithoutTextLayerKeepsContentHash(t *testing.T) {
	s, _, _ := cloudAgentProfileFixture(t)
	view := saveAgentProfileForTest(t, s, "user", AgentProfileRequest{
		Scope: model.AgentProfileScopeUser, Content: "",
		Budget: &AgentBudget{MaxCredits: 200},
	})
	layer := view.Layers[0]
	if layer.Budget == nil || layer.Budget.MaxCredits != 200 {
		t.Fatalf("budget-only layer lost budget: %+v", layer)
	}
	if layer.Hash != agentProfileContentHash("", layer.Budget) {
		t.Fatal("layer hash does not commit to budget")
	}
	if err := validateCloudAgentProfileSnapshot(cloudAgentProfileSnapshot{Revision: view.Revision, Hash: view.Hash, Layers: view.Layers}, cloudAgentPolicySnapshot{ProfileRevision: view.Revision, ProfileHash: view.Hash}); err != nil {
		t.Fatalf("snapshot with budget rejected: %v", err)
	}
}

func TestCloudAgentProfileTextUpdatePreservesBudget(t *testing.T) {
	s, projectID, canvasID := cloudAgentProfileFixture(t)
	initial := saveAgentProfileForTest(t, s, "user", AgentProfileRequest{
		Scope: model.AgentProfileScopeCanvas, CanvasID: canvasID, Content: "原偏好", Revision: 0,
		Budget: &AgentBudget{MaxCredits: 475, MaxGenerationTasks: 7, MaxVideoSeconds: 42},
	})
	layer := initial.Layers[0]
	if layer.Scope != model.AgentProfileScopeCanvas {
		t.Fatalf("expected canvas layer after user layer: %+v", initial.Layers)
	}

	updated := saveAgentProfileForTest(t, s, "user", AgentProfileRequest{
		Scope: model.AgentProfileScopeCanvas, ProjectID: projectID, CanvasID: canvasID,
		Content: "更新偏好", Revision: layer.Revision,
	})
	saved := updated.Layers[len(updated.Layers)-1]
	if saved.Content != "更新偏好" || saved.Budget == nil || saved.Budget.MaxCredits != 475 || saved.Budget.MaxGenerationTasks != 7 || saved.Budget.MaxVideoSeconds != 42 {
		t.Fatalf("text update did not preserve the existing budget: %+v", saved)
	}
}
